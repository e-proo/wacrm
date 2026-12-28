-- SOF-94 advisor-driven FK indexes for the private proof ledger.
CREATE INDEX inbox_recipient_identity_proofs_membership_fk_idx
  ON wacrm_internal.inbox_recipient_identity_proofs
    (account_id, provider, channel_id, connection_id, membership_id);

CREATE INDEX inbox_recipient_identity_proofs_verified_by_fk_idx
  ON wacrm_internal.inbox_recipient_identity_proofs (verified_by);
