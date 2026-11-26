import assert from "node:assert/strict";
import { buildDefaultNote, formatFileName, httpsUrl, normalizeFragrance, renderTemplate, vaultRelativePath } from "../src/format.ts";

const hostile = normalizeFragrance({
	Name: "Sauvage\n\"]] ![[secret]]",
	Brand: "Dior <script>",
	Year: "2015",
	"Image URL": "javascript:alert(1)",
	"Purchase URL": "https://user:pass@example.com/buy",
	"Main Accords": ["woody", "a\"b"],
	Notes: { Top: [{ name: "bergamot" }] },
	"Season Ranking": [{ name: "summer", score: 2.5 }, { name: "bad", score: "nope" }],
});

assert.ok(hostile);
assert.equal(hostile.imageUrl, "");
assert.equal(hostile.purchaseUrl, "");
assert.equal(hostile.complete, true);
assert.equal(hostile.seasons.length, 1);
assert.equal(httpsUrl("http://example.com/a.png"), "");
assert.equal(httpsUrl("https://cdn.example.com/a.png"), "https://cdn.example.com/a.png");
assert.equal(vaultRelativePath("../escape.json"), null);
assert.equal(vaultRelativePath("/etc/passwd"), null);
assert.equal(vaultRelativePath("Fragrances/index.json"), "Fragrances/index.json");

const note = buildDefaultNote(hostile);
const body = note.split("\n---\n").slice(1).join("\n---\n");
assert.ok(note.startsWith("---\nname: \"Sauvage \\\"]] ![[secret]]\""));
assert.equal(note.includes("javascript:"), false);
assert.equal(body.includes("[["), false);
assert.equal(body.includes("<script>"), false);

const templated = renderTemplate("name: \"{{name}}\"\nsee {{missing}} and {{name}}", hostile);
assert.equal(templated.includes("\n"), true);
assert.equal(templated.includes("{{missing}}"), true);
assert.equal(templated.split("Sauvage").length, 3);

assert.equal(formatFileName("../{{name}}", hostile).includes("/"), false);
assert.equal(formatFileName("{{brand}}", { ...hostile, brand: ".." }), "Untitled fragrance");

const lean = normalizeFragrance({ perfume_name: "Bleu", brand_name: "Chanel", main_accords: "citrus, woody" });
assert.ok(lean);
assert.equal(lean.complete, false);
assert.deepEqual(lean.accords, ["citrus", "woody"]);

console.log("format checks passed");
