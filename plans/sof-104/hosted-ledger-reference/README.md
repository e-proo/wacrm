# Hosted TEST ledger references, not active migrations

These 12 timestamped SQL files are the exact bytes preserved from the
`18e38a4a43c024354e79a8caee01f4e11532b9ad` review head. That head described
them as recovered from the hosted TEST ledger. This CI repair does not
re-query, re-apply, or edit the hosted ledger. SHA256SUMS records the exact
copies and the CI validator rejects their versions in the active path.

Do not use this folder as a deployable migration chain. Reconcile hosted
ledger parity separately with the exact environment and approved rollout.
