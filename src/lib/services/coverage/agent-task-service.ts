import { supabaseAdmin } from '@/lib/ai/admin-client'
import { loadAccountRuntimePolicy } from '@/lib/ai/runtime/runtime-policy'
import {
  isAgentBuilderV2Configuration,
  validateBuilderV2Configuration,
  type AgentBuilderTaskBinding,
} from '@/lib/ai/tasks/builder-v2'
import {
  authorizeAgentRevisionForTask,
  loadAgentRevisionCapabilities,
  loadAgentRevisionToolGrants,
} from '@/lib/ai/tasks/capability-policy'
import type { AgentTaskStartSource } from '@/lib/ai/tasks/triggers'
import { checkCoverageSelectedContactEligibility } from './selected-contact'
import { coverageSourcingCorrelationId, coverageSourcingIdempotencyKey } from './task-idempotency'
import {
  normalizeExplicitCoverageContactIds,
  parseExplicitCoverageContactIds,
  sameExplicitCoverageContacts,
} from './selected-targets'
import {
  COVERAGE_SOURCING_TASK_TYPE,
  COVERAGE_SOURCING_TASK_TYPE_V2,
  loadCoverageSourcingTaskContext,
} from './agent-task'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const ACTIVE_TASK_STATUSES = [
  'validating',
  'scheduled',
  'queued',
  'running',
  'paused',
] as const

const REQUIRED_COVERAGE_SOURCING_TOOLS = new Set([
  'coverage.get_rates@1',
  'coverage.propose_offer@2',
])

export class CoverageSourcingTaskError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 409) {
    super(message)
    this.name = 'CoverageSourcingTaskError'
    this.code = code
    this.status = status
  }
}

export interface StartCoverageSourcingTaskInput {
  accountId: string
  coverageRequestId: string
  agentId: string
  actorUserId: string | null
  /** Stable across HTTP retries; a NEW value represents a deliberate new manual task. */
  manualSubmissionId?: string
  whatsappConnectionId?: string | null
  /** Legacy one-recipient input; mutually exclusive with selectedContactIds. */
  selectedContactId?: string | null
  /** Ordered list of existing eligible CRM contacts, never raw phone numbers. */
  selectedContactIds?: readonly string[] | null
  maxTargets?: number
  maxAttemptsPerTarget?: number
  requestedTaskTypeVersion?: 1 | 2
  trigger?: AgentTaskStartSource
  /** SCH-1: reviewed schedule must execute only on the frozen published revision. */
  approvedRevisionId?: string | null
}

export interface StartCoverageSourcingTaskResult {
  taskId: string
  agentId: string
  revisionId: string
  created: boolean
}

function findCoverageBinding(
  bindings: readonly AgentBuilderTaskBinding[],
  requestedVersion?: 1 | 2,
): AgentBuilderTaskBinding | null {
  const candidateVersions = requestedVersion ? [requestedVersion] : [2, 1]
  for (const version of candidateVersions) {
    const found = bindings.find(
      (binding) =>
        binding.taskType === COVERAGE_SOURCING_TASK_TYPE.key &&
        binding.taskTypeVersion === version,
    )
    if (found) return found
  }
  return null
}

export async function startCoverageSourcingTask(
  input: StartCoverageSourcingTaskInput,
): Promise<StartCoverageSourcingTaskResult> {
  if (input.manualSubmissionId !== undefined &&
      (!UUID_RE.test(input.manualSubmissionId) || input.trigger)) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_SUBMISSION_INVALID',
      'A manual task requires a valid unique submission ID without a trigger.',
      400,
    )
  }
  let explicitContacts: readonly string[] | null
  try {
    explicitContacts = normalizeExplicitCoverageContactIds(input)
  } catch {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_SELECTED_CONTACTS_INVALID',
      'Choose between 1 and 20 unique CRM contacts; do not mix single and multiple selections.',
      400,
    )
  }

  const db = supabaseAdmin()

  const runtimePolicy = await loadAccountRuntimePolicy(db, input.accountId)
  if (
    runtimePolicy.killSwitch ||
    !runtimePolicy.multiAgentEnabled ||
    !runtimePolicy.recoveryWorkerEnabled ||
    !runtimePolicy.nativeToolsEnabled ||
    !runtimePolicy.proposalToolsEnabled ||
    !runtimePolicy.outboundTaskDeliveryEnabled
  ) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_RUNTIME_NOT_READY',
      'The account AI runtime is not enabled for live durable proposal-based Agent Tasks.',
    )
  }

  const requestContext = await loadCoverageSourcingTaskContext(db, {
    accountId: input.accountId,
    coverageRequestId: input.coverageRequestId,
  })

  // A reused Task must still match the frozen reviewed revision, including
  // an explicitly revision-bound manual submission (idempotency key includes revision).
  if (input.approvedRevisionId) {
    const { data: pinned, error: pinError } = await db.from('ai_agents')
      .select('id,status,published_revision_id')
      .eq('account_id', input.accountId).eq('id', input.agentId).maybeSingle()
    if (pinError) throw pinError
    if (!pinned || pinned.status !== 'active' ||
      pinned.published_revision_id !== input.approvedRevisionId) {
      throw new CoverageSourcingTaskError('COVERAGE_SOURCING_SCHEDULE_REVISION_CHANGED',
        'The reviewed agent revision changed and requires approval.')
    }
  }

  const { data: existingTask, error: existingError } = await db
    .from('ai_agent_tasks')
    .select('id, agent_id, agent_revision_id, target_policy')
    .eq('account_id', input.accountId)
    .eq('task_type', COVERAGE_SOURCING_TASK_TYPE.key)
    .in('task_type_version', [1, 2])
    .in('status', [...ACTIVE_TASK_STATUSES])
    .contains('task_context', {
      coverageRequestId: input.coverageRequestId,
    })
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (existingError) throw existingError

  if (existingTask) {
    const row = existingTask as {
      id: string
      agent_id: string
      agent_revision_id: string
      target_policy: Record<string, unknown> | null
    }
    if (input.approvedRevisionId && row.agent_revision_id !== input.approvedRevisionId) {
      throw new CoverageSourcingTaskError('COVERAGE_SOURCING_SCHEDULE_REVISION_CHANGED',
        'The active Task belongs to another approved agent revision.')
    }
    if (row.agent_id !== input.agentId) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_ALREADY_ACTIVE',
        'This Coverage Request already has an active sourcing task assigned to another agent.',
      )
    }
    if (input.whatsappConnectionId &&
        row.target_policy?.whatsappConnectionId !== input.whatsappConnectionId) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_CONNECTION_CHANGE_REQUIRES_TASK_EDIT',
        'This request already has an active Task on a different connection. Edit its pending configuration or wait for it to finish.',
      )
    }
    if (explicitContacts &&
        !sameExplicitCoverageContacts(
          explicitContacts,
          parseExplicitCoverageContactIds(row.target_policy ?? {}),
        )) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_TARGET_CHANGE_REQUIRES_PENDING_EDIT',
        'An active Task already targets another contact. Only a pending Task can be edited.',
      )
    }
    return {
      taskId: row.id,
      agentId: row.agent_id,
      revisionId: row.agent_revision_id,
      created: false,
    }
  }

  const { data: agent, error: agentError } = await db
    .from('ai_agents')
    .select('id, status, published_revision_id')
    .eq('account_id', input.accountId)
    .eq('id', input.agentId)
    .maybeSingle()
  if (agentError) throw agentError
  if (!agent) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_AGENT_NOT_FOUND',
      'Agent not found in this account.',
      404,
    )
  }

  const agentRow = agent as {
    id: string
    status: string
    published_revision_id: string | null
  }
  if (agentRow.status !== 'active' || !agentRow.published_revision_id) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_AGENT_NOT_ACTIVE',
      'Coverage sourcing requires an active agent with a published revision.',
    )
  }

  const revisionId = agentRow.published_revision_id
  if (input.approvedRevisionId && input.approvedRevisionId !== revisionId) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_SCHEDULE_REVISION_CHANGED',
      'The published agent revision changed after the scheduled policy was reviewed.',
    )
  }
  const { data: revision, error: revisionError } = await db
    .from('ai_agent_revisions')
    .select(
      'id, status, operational_mode, outreach_policy, max_tool_rounds',
    )
    .eq('account_id', input.accountId)
    .eq('agent_id', input.agentId)
    .eq('id', revisionId)
    .maybeSingle()
  if (revisionError) throw revisionError
  if (!revision || revision.status !== 'published') {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_REVISION_NOT_PUBLISHED',
      'The selected agent does not have an executable published revision.',
    )
  }
  if (Number(revision.max_tool_rounds ?? 0) < 1) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_TOOL_ROUNDS_DISABLED',
      'The selected agent must allow at least one tool round for supplier replies.',
    )
  }

  const rawPolicy =
    revision.outreach_policy &&
    typeof revision.outreach_policy === 'object' &&
    !Array.isArray(revision.outreach_policy)
      ? (revision.outreach_policy as Record<string, unknown>)
      : {}
  const configCandidate = {
    operationalMode: revision.operational_mode,
    bindings: rawPolicy.bindings,
  }
  if (!isAgentBuilderV2Configuration(configCandidate)) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_BUILDER_INVALID',
      'The published agent revision does not contain a valid Builder V2 configuration.',
    )
  }

  const [revisionCapabilities, revisionToolGrants] = await Promise.all([
    loadAgentRevisionCapabilities(db, {
      accountId: input.accountId,
      revisionId,
    }),
    loadAgentRevisionToolGrants(db, {
      accountId: input.accountId,
      revisionId,
    }),
  ])

  const { CURRENT_AGENT_TASK_PLATFORM } = await import(
    '@/lib/ai/tasks/current-platform'
  )
  const builderValidation = validateBuilderV2Configuration({
    config: configCandidate,
    registry: CURRENT_AGENT_TASK_PLATFORM.taskTypes,
    revisionToolGrants,
  })
  if (!builderValidation.ok) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_BUILDER_INVALID',
      builderValidation.issues.map((issue) => issue.message).join('; '),
    )
  }

  const binding = findCoverageBinding(configCandidate.bindings, input.requestedTaskTypeVersion)
  if (!binding) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_BINDING_MISSING',
      'The selected published agent revision is not configured for Coverage sourcing.',
    )
  }

  if (
    binding.targetScope.serviceIds.length > 0 &&
    !binding.targetScope.serviceIds.includes(requestContext.request.serviceId)
  ) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_SERVICE_SCOPE_DENIED',
      'The Coverage Request service is outside the agent Builder service scope.',
    )
  }

  if (binding.targetScope.domainSelector !== null) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_SELECTOR_UNSUPPORTED',
      'This Coverage sourcing Task Type does not support an additional domain selector yet.',
    )
  }

  const manifest = CURRENT_AGENT_TASK_PLATFORM.taskTypes.get(
    COVERAGE_SOURCING_TASK_TYPE.key,
    binding.taskTypeVersion,
  )
  if (!manifest) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_TASK_TYPE_NOT_REGISTERED',
      'Coverage sourcing is not registered in the current Agent Task Platform.',
      500,
    )
  }

  const authorization = authorizeAgentRevisionForTask({
    manifest,
    revisionCapabilities,
    revisionToolGrants,
  })
  if (!authorization.ok) {
    throw new CoverageSourcingTaskError(
      authorization.code,
      authorization.message,
    )
  }

  const effectiveToolIds = new Set(
    authorization.allowedTools.map(
      (tool) => `${tool.key}@${tool.version}`,
    ),
  )
  const missingRequiredTools = [...REQUIRED_COVERAGE_SOURCING_TOOLS].filter(
    (toolId) => !effectiveToolIds.has(toolId),
  )
  if (missingRequiredTools.length > 0) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_REQUIRED_TOOLS_MISSING',
      'The published revision is missing required Coverage sourcing tool grants: ' +
        missingRequiredTools.join(', '),
    )
  }

  // Route is selected per Task, never from global Agent configuration.
  // The server derives provider and validates tenant/status; the worker
  // rechecks against the immutable reservation before any provider dispatch.
  let connectionId: string | null = null
  if (input.whatsappConnectionId != null) {
    if (!UUID_RE.test(input.whatsappConnectionId)) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_CONNECTION_ID_INVALID',
        'Select a valid WhatsApp connection.',
        400,
      )
    }
    const { data: wa, error: waError } = await db.from('whatsapp_connections')
      .select('id,provider,status,archived_at,session_id')
      .eq('account_id', input.accountId)
      .eq('id', input.whatsappConnectionId).maybeSingle()
    if (waError) throw waError
    if (!wa || wa.archived_at ||
        !(wa.provider === 'meta_cloud' ? wa.status === 'connected'
          : wa.provider === 'openwa' &&
            (wa.status === 'ready' || wa.status === 'connected') &&
            wa.session_id)) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_CONNECTION_UNAVAILABLE',
        'The selected WhatsApp connection is not ready and authorized in this account.',
        409,
      )
    }
    if (manifest.messagePolicy.version === 1 && wa.provider !== 'meta_cloud') {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_V2_REQUIRED_FOR_OPENWA',
        'The published Agent Task binding must use Coverage sourcing V2 for OpenWA.',
        409,
      )
    }
    connectionId = wa.id
  }
  // A manual OpenWA Task must identify all intended recipients, not merely
  // set a maxTargets cap that could reach an arbitrary sorted supplier.
  if (connectionId && input.whatsappConnectionId &&
      manifest.messagePolicy.version === 2) {
    const { data: chosen, error: chosenError } = await db.from('whatsapp_connections')
      .select('provider').eq('account_id', input.accountId)
      .eq('id', connectionId).maybeSingle()
    if (chosenError) throw chosenError
    if (chosen?.provider === 'openwa' &&
        !explicitContacts) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_EXPLICIT_CONTACT_REQUIRED',
        'Select verified CRM contacts for this manual OpenWA Task.', 400,
      )
    }
  }
  if (explicitContacts) {
    if (input.maxTargets !== undefined &&
        input.maxTargets !== explicitContacts.length) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_SELECTED_COUNT_MISMATCH',
        'maxTargets must equal the number of explicitly selected contacts.',
        400,
      )
    }
    // Check every selected contact (not just the first or newest offer).
    // Each must exist in this tenant and must not be the requester. Supplier
    // history is only an advisory. SQL materialization checks opt-out, suppression,
    // cooldown, budgets and per-provider admission before each real send.
    for (const contactId of explicitContacts) {
      const eligibility = await checkCoverageSelectedContactEligibility(db, {
        accountId: input.accountId,
        coverageRequestId: input.coverageRequestId,
        contactId,
        coverageRegionIds: binding.targetScope.regionIds,
      })
      if (!eligibility.eligible && eligibility.reason !== 'not_eligible_supplier') {
        throw new CoverageSourcingTaskError(
          'COVERAGE_SOURCING_CONTACT_NOT_ELIGIBLE',
          eligibility.reason === 'contact_not_found'
            ? 'A selected contact does not belong to this account.'
            : 'The Coverage request owner cannot be targeted as a supplier.',
          409,
        )
      }
    }
  }
  const desiredMaxTargets = explicitContacts
    ? explicitContacts.length
    : (input.maxTargets ?? binding.maxTargets)
  const desiredAttempts = input.maxAttemptsPerTarget ?? binding.maxAttemptsPerTarget
  if (!Number.isInteger(desiredMaxTargets) || desiredMaxTargets < 1 ||
      desiredMaxTargets > binding.maxTargets ||
      !Number.isInteger(desiredAttempts) || desiredAttempts < 1 ||
      desiredAttempts > binding.maxAttemptsPerTarget) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_TASK_CAPS_INVALID',
      'Task caps must remain within the published agent Builder limits.',
      400,
    )
  }

  const taskContext = {
    coverageRequestId: input.coverageRequestId,
    request: {
      ...requestContext.request,
      attributes: { ...requestContext.request.attributes },
    },
  }
  const targetPolicy = {
    requiredTagIds: [...binding.targetScope.requiredTagIds],
    excludedTagIds: [...binding.targetScope.excludedTagIds],
    maxNewContactsPerHour: binding.maxNewContactsPerHour,
    maxContactsPerAgentPerDay: binding.maxContactsPerAgentPerDay,
    cooldownMinutes: binding.cooldownMinutes,
    coverageRegionIds: [...binding.targetScope.regionIds],
    ...(connectionId ? { whatsappConnectionId: connectionId } : {}),
    ...(explicitContacts && explicitContacts.length === 1
      ? { selectedContactId: explicitContacts[0] }
      : explicitContacts
        ? { selectedContactIds: [...explicitContacts] }
        : {}),
  }
  const budgetPolicy = {
    source: 'agent_builder_v2',
    approvalMode: binding.approvalMode,
    maxFollowups: binding.maxFollowups,
    workingHours: {
      ...binding.workingHours,
      weekdays: [...binding.workingHours.weekdays],
    },
    dailyMessageBudget: binding.dailyMessageBudget,
    dailyTokenBudget: binding.dailyTokenBudget,
  }

  const identity = {
    coverageRequestId: input.coverageRequestId,
    agentId: input.agentId,
    revisionId,
    sourceKey: input.trigger?.sourceKey,
    manualSubmissionId: input.manualSubmissionId,
  }
  const idempotencyKey = coverageSourcingIdempotencyKey(identity)
  const correlationId = coverageSourcingCorrelationId(identity)

  // An earlier terminal Task must never be reported as a NEW creation.
  // The UI sends a fresh manualSubmissionId for a deliberate new task while
  // retaining it for uncertain HTTP retries. Lookups always remain tenant scoped.
  const { data: replay, error: replayError } = await db.from('ai_agent_tasks')
    .select('id,agent_id,agent_revision_id,target_policy,max_targets,max_attempts_per_target')
    .eq('account_id', input.accountId)
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle()
  if (replayError) throw replayError
  if (replay) {
    let previousRecipients: readonly string[] | null
    try {
      previousRecipients = parseExplicitCoverageContactIds(replay.target_policy ?? {})
    } catch {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_REPLAY_SCOPE_CONFLICT',
        'A previous submission has an incompatible recipient policy.',
      )
    }
    const policy = replay.target_policy && typeof replay.target_policy === 'object'
      ? replay.target_policy as Record<string, unknown> : {}
    const previousConnection = typeof policy.whatsappConnectionId === 'string'
      ? policy.whatsappConnectionId : null
    if (replay.agent_id !== input.agentId || replay.agent_revision_id !== revisionId ||
        !sameExplicitCoverageContacts(explicitContacts, previousRecipients) ||
        previousConnection !== connectionId ||
        replay.max_targets !== desiredMaxTargets ||
        replay.max_attempts_per_target !== desiredAttempts) {
      throw new CoverageSourcingTaskError(
        'COVERAGE_SOURCING_REPLAY_SCOPE_CONFLICT',
        'This submission ID was already used with different task settings.',
      )
    }
    return { taskId: replay.id, agentId: input.agentId, revisionId, created: false }
  }

  const { data: taskId, error: createError } = await db.rpc(
    'create_ai_agent_task',
    {
      p_account_id: input.accountId,
      p_task_type: COVERAGE_SOURCING_TASK_TYPE.key,
      p_task_type_version: manifest.version,
      p_agent_id: input.agentId,
      p_agent_revision_id: revisionId,
      p_trigger_type: input.trigger?.triggerType ?? 'manual',
      p_trigger_ref:
        input.trigger?.triggerRef ??
        'coverage_request:' + input.coverageRequestId,
      p_objective:
        'Source compatible coverage capacity for the frozen Coverage Request.',
      p_task_context: taskContext,
      p_target_policy: targetPolicy,
      p_channel: 'whatsapp',
      p_max_targets: desiredMaxTargets,
      p_max_attempts_per_target: desiredAttempts,
      p_budget_policy: budgetPolicy,
      p_scheduled_at: null,
      p_idempotency_key: idempotencyKey,
      p_correlation_id: correlationId,
      p_created_by: input.actorUserId,
    },
  )
  if (createError) throw createError
  if (typeof taskId !== 'string' || !taskId) {
    throw new CoverageSourcingTaskError(
      'COVERAGE_SOURCING_TASK_CREATE_FAILED',
      'The Coverage sourcing task could not be created.',
      500,
    )
  }

  return {
    taskId,
    agentId: input.agentId,
    revisionId,
    created: true,
  }
}
