CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  language TEXT NOT NULL,          -- ar | en
  emirate TEXT NOT NULL,
  area TEXT NOT NULL,
  plan TEXT NOT NULL,
  plan_type TEXT NOT NULL,         -- postpaid | prepaid | fiber
  balance_aed REAL NOT NULL        -- amount owed; credits reduce it
);

CREATE TABLE bills (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  period TEXT NOT NULL,            -- YYYY-MM
  amount_aed REAL NOT NULL,
  status TEXT NOT NULL,            -- paid | unpaid
  due_date TEXT NOT NULL
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL,              -- sim | device | fiber
  item TEXT NOT NULL,
  status TEXT NOT NULL,            -- processing | shipped | delivered | scheduled
  eta TEXT
);

CREATE TABLE outages (
  id TEXT PRIMARY KEY,
  emirate TEXT NOT NULL,
  area TEXT NOT NULL,
  service TEXT NOT NULL,           -- fiber | mobile
  status TEXT NOT NULL,            -- active | resolved
  started_at TEXT NOT NULL,
  eta TEXT,
  description TEXT NOT NULL
);

CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL,              -- fiber_install | technician
  slot TEXT NOT NULL,
  status TEXT NOT NULL             -- booked | cancelled
);

CREATE TABLE tickets (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,            -- open | resolved
  created_at TEXT NOT NULL
);

CREATE TABLE credits (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  amount_aed REAL NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE idempotency (
  key TEXT PRIMARY KEY,
  response TEXT NOT NULL
);

CREATE INDEX bills_customer ON bills(customer_id);
CREATE INDEX orders_customer ON orders(customer_id);
CREATE INDEX outages_area ON outages(area);
