-- Supabase (PostgreSQL) Schema with Row Level Security for Tubewell Khatabook

CREATE TABLE IF NOT EXISTS public.farmers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  village TEXT DEFAULT '',
  rate_hr NUMERIC(10, 2) NOT NULL DEFAULT 150,
  rate_bigha NUMERIC(10, 2) NOT NULL DEFAULT 600,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  farmer_id UUID NOT NULL REFERENCES public.farmers(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('water', 'payment')),
  mode TEXT NOT NULL,
  hours NUMERIC(8, 2) NOT NULL DEFAULT 0,
  bigha NUMERIC(8, 2) NOT NULL DEFAULT 0,
  rate NUMERIC(10, 2) NOT NULL DEFAULT 0,
  amount NUMERIC(12, 2) NOT NULL,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.farmers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners manage their farmers"
  ON public.farmers FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE POLICY "Owners manage their ledger entries"
  ON public.ledger_entries FOR ALL
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);
