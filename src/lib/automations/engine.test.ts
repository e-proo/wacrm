import { describe, it, expect, beforeEach, vi } from "vitest";

// Shared mock state for the service-role client. Lives in a hoisted block
// so the vi.mock factory below can close over it.
const h = vi.hoisted(() => ({
  sendReviewed: vi.fn(),
  inspect: vi.fn(),
  park: vi.fn(),
  state: {
    outboundReview: false,
    enforceStepScope: false,
    owned: null as { id: string } | null,
    ownedCustomField: null as { id: string } | null,
    automations: [] as Record<string, unknown>[],
    steps: [] as Record<string, unknown>[],
    fromCalls: [] as string[],
    updateCalls: [] as { table: string; filters: [string, string, unknown][] }[],
    upsertCalls: [] as { table: string; payload: unknown }[],
    logInserts: [] as Record<string, unknown>[],
    logUpdates: [] as Record<string, unknown>[],
  },
}));

vi.mock("./admin-client", () => {
  const { state } = h;

  function resolve(ops: {
    table: string;
    type: string;
    payload?: unknown;
    filters: [string, string, unknown][];
  }) {
    const { table, type } = ops;
    if (table === "contacts") {
      if (type === "update") {
        state.updateCalls.push({ table, filters: ops.filters });
        return { data: null, error: null };
      }
      // ownership guard / condition read
      return { data: state.owned, error: null };
    }
    if (table === "custom_fields") {
      // account-scoped ownership lookup for a custom field definition
      return { data: state.ownedCustomField, error: null };
    }
    if (table === "contact_custom_values") {
      if (type === "upsert") {
        state.upsertCalls.push({ table, payload: ops.payload });
        return { data: null, error: null };
      }
      return { data: null, error: null };
    }
    if (table === "automations") {
      const requestedId = ops.filters.find(([, name]) => name === "id")
      if (requestedId) return { data: state.automations.find((rule) =>
        rule.id === requestedId[2] && ops.filters.some(([, name, value]) =>
          name === "account_id" && value === rule.account_id)), error: null }
      return { data: state.automations, error: null };
    }
    if (table === "automation_logs") {
      if (type === "insert") {
        state.logInserts.push(ops.payload as Record<string, unknown>);
        return { data: { id: "log1" }, error: null };
      }
      if (type === "update") {
        state.logUpdates.push(ops.payload as Record<string, unknown>);
        return { data: null, error: null };
      }
      return { data: { steps_executed: [], status: "success" }, error: null };
    }
    if (table === "automation_pending_executions" && type === "update") {
      state.updateCalls.push({ table, filters: ops.filters });
      state.upsertCalls.push({ table, payload: ops.payload });
      return { data: null, error: null };
    }
    if (table === "automation_steps") {
      const scope = ops.filters.find(([, name]) => name === "parent_step_id")
      return { data: state.enforceStepScope && scope
        ? state.steps.filter((step) => step.parent_step_id === scope[2]) : state.steps, error: null }
    }
    return { data: null, error: null };
  }

  function builder(table: string) {
    const ops = {
      table,
      type: "select",
      payload: undefined as unknown,
      filters: [] as [string, string, unknown][],
    };
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (p: unknown) => ((ops.type = "insert"), (ops.payload = p), b),
      update: (p: unknown) => ((ops.type = "update"), (ops.payload = p), b),
      delete: () => ((ops.type = "delete"), b),
      upsert: (p: unknown) => ((ops.type = "upsert"), (ops.payload = p), b),
      eq: (k: string, v: unknown) => (ops.filters.push(["eq", k, v]), b),
      gte: () => b,
      is: (k: string, v: unknown) => (ops.filters.push(["is", k, v]), b),
      order: () => b,
      limit: () => b,
      single: () => Promise.resolve(resolve(ops)),
      maybeSingle: () => Promise.resolve(resolve(ops)),
      then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
        Promise.resolve(resolve(ops)).then(onF, onR),
    };
    return b;
  }

  return {
    supabaseAdmin: () => ({
      from: (t: string) => {
        state.fromCalls.push(t);
        return builder(t);
      },
      rpc: (name: string, args: unknown) => name === "inspect_reviewed_automation_outbound_attempt_v1"
        ? h.inspect(args) : name === "park_reviewed_automation_openwa_occurrence_v1"
          ? h.park(args) : Promise.resolve({ error: null }),
    }),
  };
});

vi.mock("./meta-send", () => ({
  engineSendText: vi.fn(async () => ({ whatsapp_message_id: "m1" })),
  engineSendTemplate: vi.fn(async () => ({ whatsapp_message_id: "m1" })),
  engineSendInteractive: vi.fn(async () => ({ whatsapp_message_id: "m1" })),
}));

vi.mock("@/lib/whatsapp/outbound-policy-review-mode", async original => ({
  ...(await original<typeof import("@/lib/whatsapp/outbound-policy-review-mode")>()),
  isOutboundPolicyReviewEnabled: () => h.state.outboundReview,
}));

vi.mock("@/lib/whatsapp/send-message", () => ({ sendMessageToConversation: h.sendReviewed }));

import { resumePendingExecution, runAutomationsForTrigger, triggerMatches } from "./engine";
import { engineSendText, engineSendTemplate, engineSendInteractive } from "./meta-send";
import type { Automation, KeywordMatchTriggerConfig } from "@/types";

const ACCOUNT = "acct-1";

beforeEach(() => {
  vi.clearAllMocks();
  h.inspect.mockReset().mockResolvedValue({ data: null, error: null });
  h.sendReviewed.mockReset();
  h.park.mockReset().mockResolvedValue({ data: null, error: null });
  h.state.outboundReview = false;
  h.state.enforceStepScope = false;
  h.state.owned = null;
  h.state.ownedCustomField = null;
  h.state.automations = [];
  h.state.steps = [];
  h.state.fromCalls = [];
  h.state.updateCalls = [];
  h.state.upsertCalls = [];
  h.state.logInserts = [];
  h.state.logUpdates = [];
});

describe("runAutomationsForTrigger — tenant isolation", () => {
  it("refuses to dispatch when the contact is not in the account (GHSA-63cv-2c49-m5v3)", async () => {
    // Ownership lookup returns nothing — the contact belongs to another tenant.
    h.state.owned = null;
    // If the guard failed, this automation would run an update_contact_field step.
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [updateStep()];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "victim-contact-uuid",
      context: { message_text: "manual trigger" },
    });

    // Bailed at the guard: never fetched automations, never wrote a contact.
    expect(h.state.fromCalls).toContain("contacts");
    expect(h.state.fromCalls).not.toContain("automations");
    expect(h.state.updateCalls).toHaveLength(0);
  });

  it("proceeds past the guard when the contact belongs to the account", async () => {
    h.state.owned = { id: "c1" };
    h.state.automations = []; // no matching automations; just prove we got past the guard

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    expect(h.state.fromCalls).toContain("automations");
  });

  it("scopes the update_contact_field write to the automation's account", async () => {
    h.state.owned = { id: "c1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [updateStep()];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    expect(h.state.updateCalls).toHaveLength(1);
    const filters = h.state.updateCalls[0].filters;
    expect(filters).toContainEqual(["eq", "id", "c1"]);
    expect(filters).toContainEqual(["eq", "account_id", ACCOUNT]);
  });
});

describe("automation_logs — status is seeded pessimistically (issue #409)", () => {
  it("writes the log row as 'failed' before any step runs", async () => {
    h.state.owned = { id: "c1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [updateStep()];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    // The insert happens before execution, so a run killed mid-flight must
    // not leave behind a row that claims it succeeded.
    expect(h.state.logInserts).toHaveLength(1);
    expect(h.state.logInserts[0]).toMatchObject({
      status: "failed",
      steps_executed: [],
    });
  });

  it("still promotes the log to 'success' once the steps complete", async () => {
    h.state.owned = { id: "c1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [updateStep()];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    // The seed is only a floor — the outermost scope still writes the real
    // verdict, so a completed run reports success as it always did.
    const withStatus = h.state.logUpdates.filter((u) => "status" in u);
    expect(withStatus.at(-1)).toMatchObject({ status: "success" });
  });
});

describe("update_contact_field — custom fields", () => {
  it("upserts contact_custom_values when the field is account-owned", async () => {
    h.state.owned = { id: "c1" };
    h.state.ownedCustomField = { id: "cf1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [customStep("custom:cf1", "Premium")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    // No direct contacts column write for a custom field.
    expect(h.state.updateCalls).toHaveLength(0);
    expect(h.state.upsertCalls).toHaveLength(1);
    expect(h.state.upsertCalls[0].payload).toEqual({
      contact_id: "c1",
      custom_field_id: "cf1",
      value: "Premium",
    });
  });

  it("interpolates {{ vars.* }} into the custom value", async () => {
    h.state.owned = { id: "c1" };
    h.state.ownedCustomField = { id: "cf1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [customStep("custom:cf1", "{{ vars.source }}")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: { vars: { source: "WhatsApp Ad" } },
    });

    expect(h.state.upsertCalls).toHaveLength(1);
    expect(
      (h.state.upsertCalls[0].payload as { value: string }).value,
    ).toBe("WhatsApp Ad");
  });

  it("refuses to write a custom field from another account", async () => {
    h.state.owned = { id: "c1" };
    h.state.ownedCustomField = null; // account-scoped lookup finds nothing
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [customStep("custom:foreign-cf", "x")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    expect(h.state.upsertCalls).toHaveLength(0);
    expect(h.state.updateCalls).toHaveLength(0);
  });
});

describe("send_webhook — SSRF guard (GHSA-8jqh-598v-rfxc)", () => {
  it("refuses a private / link-local destination and never calls fetch", async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    h.state.owned = { id: "c1" };
    h.state.automations = [automationWithUpdateStep()];
    // Aimed at the cloud metadata endpoint — the classic SSRF target.
    h.state.steps = [webhookStep("http://169.254.169.254/latest/meta-data/")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    // The automation matched and its steps were loaded (so we genuinely
    // reached the send_webhook case)...
    expect(h.state.fromCalls).toContain("automation_steps");
    // ...yet the guard blocked it before any outbound request left the box.
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});

function webhookStep(url: string) {
  return {
    id: "s1",
    automation_id: "a1",
    step_type: "send_webhook",
    position: 0,
    parent_step_id: null,
    step_config: { url, headers: { "Metadata-Flavor": "Google" }, body_template: "{}" },
  };
}

function automationWithUpdateStep() {
  return {
    id: "a1",
    account_id: ACCOUNT,
    user_id: "u1",
    trigger_type: "new_message_received",
    trigger_config: {},
    is_active: true,
  };
}

function updateStep() {
  return {
    id: "s1",
    automation_id: "a1",
    step_type: "update_contact_field",
    position: 0,
    parent_step_id: null,
    step_config: { field: "company", value: "pwned-by-automation" },
  };
}

function customStep(field: string, value: string) {
  return {
    id: "s1",
    automation_id: "a1",
    step_type: "update_contact_field",
    position: 0,
    parent_step_id: null,
    step_config: { field, value },
  };
}

describe("triggerMatches — interactive_reply", () => {
  function automation(reply_ids: string[]): Automation {
    return {
      id: "a1",
      account_id: ACCOUNT,
      user_id: "u1",
      name: "menu step",
      trigger_type: "interactive_reply",
      trigger_config: { reply_ids },
      is_active: true,
      execution_count: 0,
      created_at: "",
      updated_at: "",
    };
  }

  it("matches when the tapped id is in reply_ids (exact)", () => {
    expect(
      triggerMatches(automation(["yes", "no"]), { interactive_reply_id: "yes" }),
    ).toBe(true);
  });

  it("does not match a different id", () => {
    expect(
      triggerMatches(automation(["yes"]), { interactive_reply_id: "maybe" }),
    ).toBe(false);
  });

  it("does not match on a substring (exact only)", () => {
    expect(
      triggerMatches(automation(["yes"]), { interactive_reply_id: "yes_please" }),
    ).toBe(false);
  });

  it("does not match when no reply id is present or config is empty", () => {
    expect(triggerMatches(automation(["yes"]), {})).toBe(false);
    expect(triggerMatches(automation([]), { interactive_reply_id: "yes" })).toBe(false);
  });
});

describe("triggerMatches — tag_added", () => {
  function automation(tagId?: string): Automation {
    return {
      id: "a1",
      account_id: ACCOUNT,
      user_id: "u1",
      name: "tag follow-up",
      trigger_type: "tag_added",
      trigger_config: tagId ? { tag_id: tagId } : {},
      is_active: true,
      execution_count: 0,
      created_at: "",
      updated_at: "",
    };
  }

  it("matches only the exact tag id", () => {
    expect(triggerMatches(automation("tag-a"), { tag_id: "tag-a" })).toBe(true);
    expect(triggerMatches(automation("tag-a"), { tag_id: "tag-ab" })).toBe(false);
  });

  it("fails closed when the config or event tag is missing", () => {
    expect(triggerMatches(automation(), { tag_id: "tag-a" })).toBe(false);
    expect(triggerMatches(automation("tag-a"), {})).toBe(false);
    expect(triggerMatches(automation("tag-a"), undefined)).toBe(false);
  });
});

describe("tag_added — conversation policy", () => {
  it("records a clear failed step when the contact has no conversation", async () => {
    h.state.owned = { id: "c1" };
    h.state.automations = [{
      id: "a1",
      account_id: ACCOUNT,
      user_id: "u1",
      name: "tag outreach",
      trigger_type: "tag_added",
      trigger_config: { tag_id: "tag-a" },
      is_active: true,
    }];
    h.state.steps = [{
      id: "s1",
      automation_id: "a1",
      step_type: "send_message",
      position: 0,
      parent_step_id: null,
      step_config: { text: "Hello" },
    }];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "tag_added",
      contactId: "c1",
      context: { tag_id: "tag-a" },
    });

    expect(h.state.logUpdates).toContainEqual(expect.objectContaining({
      status: "failed",
      error_message: "tag_added automation cannot send: contact has no existing conversation",
    }));
  });
});

describe("triggerMatches — keyword_match", () => {
  function automation(
    cfg: Partial<KeywordMatchTriggerConfig> & { keywords: string[] },
  ): Automation {
    return {
      id: "a1",
      account_id: ACCOUNT,
      user_id: "u1",
      name: "kw",
      trigger_type: "keyword_match",
      trigger_config: { match_type: "contains", ...cfg },
      is_active: true,
    } as unknown as Automation;
  }

  const on = (a: Automation, text: string) =>
    triggerMatches(a, { message_text: text });

  it("keeps `contains` as a raw substring test", () => {
    // Issue #409 asked for this to become word-boundary matching. It
    // deliberately did NOT change: existing automations relying on
    // substring behaviour ("cat" firing on "category") must keep working,
    // and `contains` is the builder's default. `word` is the opt-in fix.
    expect(on(automation({ keywords: ["k"] }), "thanks")).toBe(true);
    expect(on(automation({ keywords: ["cat"] }), "category")).toBe(true);
  });

  it("`word` matches only standalone words", () => {
    const a = automation({ keywords: ["k"], match_type: "word" });
    expect(on(a, "thanks")).toBe(false);
    expect(on(a, "k")).toBe(true);
    expect(on(a, "press k to continue")).toBe(true);
    expect(on(a, "press K!")).toBe(true);
  });

  it("`word` respects punctuation and line edges around the keyword", () => {
    const a = automation({ keywords: ["hi"], match_type: "word" });
    expect(on(a, "hi")).toBe(true);
    expect(on(a, "hi!")).toBe(true);
    expect(on(a, "(hi)")).toBe(true);
    expect(on(a, "say hi.")).toBe(true);
    expect(on(a, "this")).toBe(false);
    expect(on(a, "hiya")).toBe(false);
  });

  it("`word` handles a keyword that itself carries punctuation", () => {
    // `\b` can't do this: /\bhi!\b/ demands a word char after the "!",
    // so it never matches. Hence the lookaround implementation.
    const a = automation({ keywords: ["hi!"], match_type: "word" });
    expect(on(a, "say hi!")).toBe(true);
    expect(on(a, "hi! there")).toBe(true);
  });

  it("`word` treats regex metacharacters in a keyword as literal", () => {
    // Account-supplied free text — an unescaped "(" would throw.
    const a = automation({ keywords: ["c++ (beginner)"], match_type: "word" });
    expect(on(a, "I want the c++ (beginner) course")).toBe(true);
    expect(on(a, "I want the cxx beginner course")).toBe(false);
    expect(() => on(automation({ keywords: ["("], match_type: "word" }), "(")).not.toThrow();
  });

  it("`word` is case-insensitive unless case_sensitive is set", () => {
    expect(on(automation({ keywords: ["Hi"], match_type: "word" }), "hi")).toBe(true);
    expect(
      on(
        automation({ keywords: ["Hi"], match_type: "word", case_sensitive: true }),
        "hi",
      ),
    ).toBe(false);
    expect(
      on(
        automation({ keywords: ["Hi"], match_type: "word", case_sensitive: true }),
        "Hi",
      ),
    ).toBe(true);
  });

  it("`word` finds a space-delimited keyword in a non-Latin script", () => {
    // ASCII `\b` fails outright here — every character of "안녕" is a
    // non-word character to it, so /\b안녕\b/ matches nothing.
    const a = automation({ keywords: ["안녕"], match_type: "word" });
    expect(on(a, "안녕")).toBe(true);
    expect(on(a, "저기 안녕 하세요")).toBe(true);
    // Documented limitation, not an accident: a language written without
    // spaces has no word edge inside a run of characters.
    expect(on(a, "안녕하세요")).toBe(false);
  });

  it("`exact` still requires the whole message to be the keyword", () => {
    const a = automation({ keywords: ["hi"], match_type: "exact" });
    expect(on(a, "hi")).toBe(true);
    expect(on(a, "hi there")).toBe(false);
  });

  it("ignores empty keywords and empty messages in `word` mode", () => {
    expect(on(automation({ keywords: [""], match_type: "word" }), "anything")).toBe(false);
    expect(on(automation({ keywords: ["hi"], match_type: "word" }), "")).toBe(false);
  });
});

describe("outbound policy review at the automation execution entrypoint", () => {
  const trigger = () => runAutomationsForTrigger({
    accountId: ACCOUNT,
    triggerType: "new_message_received",
    contactId: "c1",
    context: { conversation_id: "v1", message_text: "yes", vars: { owner_approved: true, consent: true, pilot: "off" } },
  });
  const sendStep = (kind: string, parent: string | null = null) => ({
    ...updateStep(), id: "send1", step_type: kind, parent_step_id: parent,
    step_config: { text: "fixture", template_name: "fixture", owner_approved: true },
  });

  beforeEach(() => {
    h.state.outboundReview = true;
    h.state.owned = { id: "c1" };
    h.state.automations = [automationWithUpdateStep()];
  });

  it.each(["send_message", "send_template", "send_buttons", "send_list"])(
    "does not use any provider facade for %s without a persisted rule approval", async (kind) => {
      h.state.steps = [sendStep(kind)];
      await trigger();
      expect(engineSendText).not.toHaveBeenCalled();
      expect(engineSendTemplate).not.toHaveBeenCalled();
      expect(engineSendInteractive).not.toHaveBeenCalled();
      expect(h.state.fromCalls).not.toContain("conversations");
      expect(h.state.logUpdates).toContainEqual(expect.objectContaining({
        status: "failed", error_message: "AUTOMATION_OUTBOUND_RULE_APPROVAL_REQUIRED",
      }));
    },
  );

  it("preserves non-send automation steps during review", async () => {
    h.state.steps = [updateStep()];
    await trigger();
    expect(h.state.updateCalls).toContainEqual(expect.objectContaining({ table: "contacts" }));
    expect(engineSendText).not.toHaveBeenCalled();
  });

  it("propagates a nested denial without reporting success or running the following step", async () => {
    h.state.enforceStepScope = true;
    h.state.steps = [{
      ...updateStep(), id: "condition", step_type: "condition",
      step_config: { subject: "message_content", value: "yes" },
    }, sendStep("send_message", "condition"), { ...updateStep(), position: 1 }];
    await trigger();
    expect(engineSendText).not.toHaveBeenCalled();
    expect(h.state.updateCalls).not.toContainEqual(expect.objectContaining({ table: "contacts" }));
    expect(h.state.logUpdates.filter((event) => "status" in event).at(-1))
      .toMatchObject({ status: "failed", error_message: "AUTOMATION_OUTBOUND_RULE_APPROVAL_REQUIRED" });
  });

  it("also denies a saved wait continuation, keeping original run identity and failing the pending row", async () => {
    h.state.steps = [sendStep("send_message", "condition")];
    await resumePendingExecution({
      id: "pending1", automation_id: "a1", account_id: ACCOUNT, user_id: "u1", contact_id: "c1",
      log_id: "log1", parent_step_id: "condition", branch: "yes", next_step_position: 1,
      context: { conversation_id: "v1" },
    });
    expect(engineSendText).not.toHaveBeenCalled();
    expect(h.state.logUpdates).toContainEqual(expect.objectContaining({
      status: "failed", error_message: "AUTOMATION_OUTBOUND_RULE_APPROVAL_REQUIRED",
    }));
    expect(h.state.upsertCalls).toContainEqual({
      table: "automation_pending_executions", payload: { status: "failed" },
    });
    expect(h.state.updateCalls).toContainEqual({
      table: "automation_pending_executions", filters: [["eq", "id", "pending1"], ["eq", "account_id", ACCOUNT]],
    });
  });

  it("parks the exact verified inbound source without executing or creating a second app log", async () => {
    const source = "47000000-0000-4000-8000-000000000001";
    h.state.steps = [sendStep("send_message")];
    h.park.mockResolvedValue({ data: "47000000-0000-4000-8000-000000000002", error: null });
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: "new_message_received",
      contactId: "c1", verifiedOpenWAInboundMessageId: source,
      context: { vars: { verifiedOpenWAInboundMessageId: "untrusted" } } });
    expect(h.park).toHaveBeenCalledExactlyOnceWith({
      p_account_id: ACCOUNT, p_rule_id: "a1", p_source_message_id: source,
    });
    expect(h.state.logInserts).toHaveLength(0);
    expect(h.inspect).not.toHaveBeenCalled();
    expect(h.sendReviewed).not.toHaveBeenCalled();
    expect(engineSendText).not.toHaveBeenCalled();
  });

  it("cannot promote source flags supplied within ordinary trigger context", async () => {
    h.state.steps = [sendStep("send_message")];
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: "new_message_received",
      contactId: "c1", context: { vars: { verifiedOpenWAInboundMessageId: "47000000-0000-4000-8000-000000000001" } } });
    expect(h.park).not.toHaveBeenCalled();
    expect(h.sendReviewed).not.toHaveBeenCalled();
  });

  it("uses the same stored log and exact grant for initial/reviewed text dispatch", async () => {
    h.state.steps = [sendStep("send_message")];
    const approvalId = "47000000-0000-4000-8000-000000000001";
    const conversationId = "47000000-0000-4000-8000-000000000002";
    const connectionId = "47000000-0000-4000-8000-000000000003";
    h.inspect.mockResolvedValue({ data: { approvalId, conversationId, connectionId }, error: null });
    h.sendReviewed.mockResolvedValue({ whatsappMessageId: "simulated" });
    await trigger();
    expect(h.inspect).toHaveBeenCalledExactlyOnceWith({
      p_account_id: ACCOUNT, p_rule_id: "a1", p_step_id: "send1", p_log_id: "log1",
      p_contact_id: "c1", p_attempt_key: "automation:log1:send1", p_payload_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(h.sendReviewed).toHaveBeenCalledExactlyOnceWith(expect.anything(), ACCOUNT, expect.objectContaining({
      workload: "automation", reviewedOutbound: { path: "automation", approvalId },
      conversationId, connectionId, expectedContactId: "c1", idempotencyKey: "automation:log1:send1",
    }));
    expect(engineSendText).not.toHaveBeenCalled();
  });

  it("leaves the legacy facade and its original stable send key unchanged outside review", async () => {
    h.state.outboundReview = false;
    h.state.steps = [sendStep("send_message")];
    await trigger();
    expect(engineSendText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      accountId: ACCOUNT, contactId: "c1", conversationId: "v1", engineIdempotencyKey: "automation:log1:send1",
    }));
  });
});

