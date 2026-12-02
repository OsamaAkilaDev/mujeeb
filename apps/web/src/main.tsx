import { mount } from "./widget/main.tsx";

// Placeholder until the demo page: ?lang=en|ar&persona=<id>
const q = new URLSearchParams(location.search);
mount({
  tenant: "rimal",
  lang: q.get("lang") === "en" ? "en" : "ar",
  personaId: q.get("persona") ?? undefined,
});
