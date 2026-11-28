import { requireApiKey } from "./auth.ts";
import appointments from "./routes/appointments.ts";
import bills from "./routes/bills.ts";
import credits from "./routes/credits.ts";
import customers from "./routes/customers.ts";
import orders from "./routes/orders.ts";
import outages from "./routes/outages.ts";
import tickets from "./routes/tickets.ts";
import { newApp } from "./schemas.ts";
import { resetDb, seedIfEmpty } from "./seed.ts";

const app = newApp();

app.openAPIRegistry.registerComponent("securitySchemes", "ApiKey", {
  type: "apiKey",
  in: "header",
  name: "x-api-key",
});
app.doc31("/openapi.json", {
  openapi: "3.1.0",
  info: { title: "Rimal Telecom API (mock)", version: "1.0.0" },
  security: [{ ApiKey: [] }],
});

app.use("*", async (c, next) => (c.req.path === "/openapi.json" ? next() : requireApiKey(c, next)));
app.use("*", async (c, next) => {
  await seedIfEmpty(c.env.DB);
  await next();
});

app.post("/reset", async (c) => {
  await resetDb(c.env.DB);
  return c.json({ ok: true });
});

for (const routes of [customers, bills, orders, outages, appointments, tickets, credits]) {
  app.route("/", routes);
}

export default app;
