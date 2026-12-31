-- Add the public business status used after a persisted external release.
-- Keep this enum-only so later migrations can safely reference the new value.
alter type public.proposal_status add value if not exists 'released' before 'archived';
