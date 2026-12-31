-- Phase 4 proposal review statuses. Keep enum additions in their own migration
-- so later migrations can safely use the values after this file commits.
alter type public.proposal_status add value if not exists 'in_review' before 'archived';
alter type public.proposal_status add value if not exists 'approved' before 'archived';
alter type public.proposal_status add value if not exists 'changes_requested' before 'archived';
alter type public.proposal_status add value if not exists 'rejected' before 'archived';
