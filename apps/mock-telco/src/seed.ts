// Demo data for Rimal Telecom (fictional). Personas used in the live demo:
//   c_fatima — postpaid, 2 unpaid bills
//   c_ahmed  — fiber in Al Barsha, where there is an active outage

type C = [
  id: string,
  name: string,
  phone: string,
  language: "ar" | "en",
  emirate: string,
  area: string,
  plan: string,
  planType: "postpaid" | "prepaid" | "fiber",
  balanceAed: number,
];

export const customers: C[] = [
  [
    "c_fatima",
    "Fatima Al Mansoori",
    "+971501234567",
    "ar",
    "Dubai",
    "Dubai Marina",
    "Rimal Plus 150",
    "postpaid",
    412.5,
  ],
  [
    "c_ahmed",
    "Ahmed Hassan",
    "+971502345678",
    "ar",
    "Dubai",
    "Al Barsha",
    "Rimal Fiber 500 Mbps",
    "fiber",
    0,
  ],
  ["c_sara", "Sara Khan", "+971503456789", "en", "Dubai", "JLT", "Rimal Plus 100", "postpaid", 120],
  [
    "c_omar",
    "Omar Al Hashimi",
    "+971504567890",
    "ar",
    "Abu Dhabi",
    "Khalifa City",
    "Rimal Fiber 1 Gbps",
    "fiber",
    389,
  ],
  [
    "c_layla",
    "Layla Haddad",
    "+971505678901",
    "ar",
    "Sharjah",
    "Al Majaz",
    "Rimal Prepaid Flex",
    "prepaid",
    0,
  ],
  [
    "c_john",
    "John Mitchell",
    "+971506789012",
    "en",
    "Dubai",
    "Downtown Dubai",
    "Rimal Plus 250",
    "postpaid",
    0,
  ],
  [
    "c_mariam",
    "Mariam Al Zaabi",
    "+971507890123",
    "ar",
    "Abu Dhabi",
    "Al Reem Island",
    "Rimal Plus 150",
    "postpaid",
    175.75,
  ],
  [
    "c_youssef",
    "Youssef Ibrahim",
    "+971508901234",
    "ar",
    "Sharjah",
    "Al Nahda",
    "Rimal Fiber 250 Mbps",
    "fiber",
    299,
  ],
  [
    "c_priya",
    "Priya Nair",
    "+971509012345",
    "en",
    "Dubai",
    "Al Barsha",
    "Rimal Fiber 500 Mbps",
    "fiber",
    0,
  ],
  [
    "c_khalid",
    "Khalid Al Suwaidi",
    "+971551234567",
    "ar",
    "Dubai",
    "Jumeirah",
    "Rimal Plus 500",
    "postpaid",
    0,
  ],
  [
    "c_nour",
    "Nour El Din",
    "+971552345678",
    "ar",
    "Dubai",
    "Al Barsha",
    "Rimal Plus 100",
    "postpaid",
    98.5,
  ],
  [
    "c_aisha",
    "Aisha Rahman",
    "+971553456789",
    "en",
    "Abu Dhabi",
    "Al Khalidiyah",
    "Rimal Prepaid Flex",
    "prepaid",
    0,
  ],
  [
    "c_hamad",
    "Hamad Al Nuaimi",
    "+971554567890",
    "ar",
    "Ajman",
    "Al Nuaimiya",
    "Rimal Fiber 250 Mbps",
    "fiber",
    0,
  ],
  [
    "c_elena",
    "Elena Petrova",
    "+971555678901",
    "en",
    "Dubai",
    "Dubai Marina",
    "Rimal Plus 150",
    "postpaid",
    210,
  ],
  [
    "c_tariq",
    "Tariq Aziz",
    "+971556789012",
    "ar",
    "Sharjah",
    "Al Khan",
    "Rimal Prepaid Flex",
    "prepaid",
    0,
  ],
  [
    "c_huda",
    "Huda Al Marri",
    "+971557890123",
    "ar",
    "Dubai",
    "Mirdif",
    "Rimal Fiber 1 Gbps",
    "fiber",
    0,
  ],
  [
    "c_rahul",
    "Rahul Sharma",
    "+971558901234",
    "en",
    "Dubai",
    "Al Qusais",
    "Rimal Plus 100",
    "postpaid",
    55,
  ],
  [
    "c_salma",
    "Salma Fathy",
    "+971559012345",
    "ar",
    "Abu Dhabi",
    "Mussafah",
    "Rimal Plus 150",
    "postpaid",
    0,
  ],
  [
    "c_david",
    "David Okafor",
    "+971561234567",
    "en",
    "Dubai",
    "Business Bay",
    "Rimal Fiber 500 Mbps",
    "fiber",
    389,
  ],
  [
    "c_reem",
    "Reem Al Ketbi",
    "+971562345678",
    "ar",
    "Al Ain",
    "Al Jimi",
    "Rimal Plus 250",
    "postpaid",
    0,
  ],
];

const bills: [string, string, string, number, "paid" | "unpaid", string][] = [
  ["b_fatima_10", "c_fatima", "2026-10", 206.25, "unpaid", "2026-11-05"],
  ["b_fatima_11", "c_fatima", "2026-11", 206.25, "unpaid", "2026-12-05"],
  ["b_fatima_09", "c_fatima", "2026-09", 198, "paid", "2026-10-05"],
  ["b_ahmed_11", "c_ahmed", "2026-11", 389, "paid", "2026-12-05"],
  ["b_omar_11", "c_omar", "2026-11", 389, "unpaid", "2026-12-05"],
  ["b_sara_11", "c_sara", "2026-11", 120, "unpaid", "2026-12-05"],
  ["b_mariam_11", "c_mariam", "2026-11", 175.75, "unpaid", "2026-12-05"],
  ["b_youssef_11", "c_youssef", "2026-11", 299, "unpaid", "2026-12-05"],
  ["b_nour_11", "c_nour", "2026-11", 98.5, "unpaid", "2026-12-05"],
  ["b_elena_11", "c_elena", "2026-11", 210, "unpaid", "2026-12-05"],
  ["b_rahul_11", "c_rahul", "2026-11", 55, "unpaid", "2026-12-05"],
  ["b_david_11", "c_david", "2026-11", 389, "unpaid", "2026-12-05"],
];

const orders: [string, string, "sim" | "device" | "fiber", string, string, string | null][] = [
  ["o_1001", "c_sara", "device", "iPhone 17 Pro 256GB", "shipped", "2026-11-30"],
  ["o_1002", "c_hamad", "fiber", "Fiber 250 Mbps installation", "scheduled", "2026-12-02"],
  ["o_1003", "c_layla", "sim", "eSIM activation", "processing", null],
  ["o_1004", "c_john", "device", "Rimal Wi-Fi 7 router", "delivered", null],
];

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

/** Wipes every table and re-inserts the seed. Used by setup and by eval runs. */
/** Seeds a fresh database on first use (local setup and first deploy). One 1-row read per request. */
export async function seedIfEmpty(db: D1Database): Promise<void> {
  if (!(await db.prepare("SELECT 1 FROM customers LIMIT 1").first())) await resetDb(db);
}

export async function resetDb(db: D1Database): Promise<void> {
  const tables = [
    "credits",
    "tickets",
    "appointments",
    "orders",
    "bills",
    "outages",
    "idempotency",
    "customers",
  ];
  const stmts: D1PreparedStatement[] = tables.map((t) => db.prepare(`DELETE FROM ${t}`));

  const c = db.prepare(
    "INSERT INTO customers (id, name, phone, email, language, emirate, area, plan, plan_type, balance_aed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const [id, name, phone, language, emirate, area, plan, planType, balance] of customers) {
    const email = `${id.slice(2)}@example.com`;
    stmts.push(c.bind(id, name, phone, email, language, emirate, area, plan, planType, balance));
  }
  const b = db.prepare(
    "INSERT INTO bills (id, customer_id, period, amount_aed, status, due_date) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const row of bills) stmts.push(b.bind(...row));
  const o = db.prepare(
    "INSERT INTO orders (id, customer_id, type, item, status, eta) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const row of orders) stmts.push(o.bind(...row));
  stmts.push(
    db
      .prepare(
        "INSERT INTO outages (id, emirate, area, service, status, started_at, eta, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        "out_barsha",
        "Dubai",
        "Al Barsha",
        "fiber",
        "active",
        hoursFromNow(-2),
        hoursFromNow(4),
        "Fiber cable damaged during roadworks near Al Barsha 1. Internet and TV affected.",
      ),
  );
  await db.batch(stmts);
}
