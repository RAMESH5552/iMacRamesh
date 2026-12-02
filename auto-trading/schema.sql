CREATE TABLE IF NOT EXISTS imr_at_config (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  config JSONB NOT NULL DEFAULT '{"enabled":false,"marketType":"FUTURES","symbol":"BTCUSD","optionType":"CALL","optionStrike":null,"optionExpiry":"","leverage":1,"capitalPct":5,"totalCapital":1000,"stopLossPoints":200,"minConfluence":4,"exitMode":"HOLD_UNTIL_FLIP","allowReverseEntry":true}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO imr_at_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS imr_at_signals (
  id BIGSERIAL PRIMARY KEY,
  signal_id TEXT NOT NULL UNIQUE,
  compass_side TEXT NOT NULL CHECK (compass_side IN ('UP','DOWN','SIDEWAYS','UNKNOWN')),
  anchor_price NUMERIC,
  current_price NUMERIC NOT NULL,
  up_votes INTEGER NOT NULL DEFAULT 0,
  down_votes INTEGER NOT NULL DEFAULT 0,
  confluence INTEGER NOT NULL DEFAULT 0,
  direction_score NUMERIC NOT NULL DEFAULT 0,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  result JSONB
);
CREATE INDEX IF NOT EXISTS imr_at_signals_pending_idx ON imr_at_signals (id) WHERE processed_at IS NULL;

CREATE TABLE IF NOT EXISTS imr_at_state (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  active_position JSONB,
  blocked_lock_key TEXT,
  last_signal JSONB,
  last_error TEXT,
  halted BOOLEAN NOT NULL DEFAULT FALSE,
  worker_heartbeat_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO imr_at_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS imr_at_trades (
  id BIGSERIAL PRIMARY KEY,
  client_order_id TEXT UNIQUE,
  exchange_order_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  action TEXT NOT NULL,
  size INTEGER,
  price NUMERIC,
  reason TEXT,
  status TEXT NOT NULL,
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- Owner-requested manual actions are queued and executed by the same locked worker
-- that manages automatic signals, preventing concurrent account/product mutations.
CREATE TABLE IF NOT EXISTS imr_at_manual_requests (
  id BIGSERIAL PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK (action IN ('OPEN','CLOSE')),
  side TEXT CHECK (side IN ('LONG','SHORT')),
  size INTEGER,
  stop_loss_points NUMERIC,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','PROCESSING','COMPLETED','REJECTED','FAILED')),
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS imr_at_manual_pending_idx ON imr_at_manual_requests (id) WHERE status='QUEUED';

-- Safe in-place migration for databases created before Compass score validation.
ALTER TABLE imr_at_signals ADD COLUMN IF NOT EXISTS direction_score NUMERIC NOT NULL DEFAULT 0;

ALTER TABLE imr_at_state ADD COLUMN IF NOT EXISTS worker_heartbeat_at TIMESTAMPTZ;
