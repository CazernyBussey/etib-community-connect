import assert from "node:assert/strict";
import test from "node:test";
import {
  activeBusinesses,
  findBusiness,
  getDirectoryOptions,
  loadCatalog,
  searchBusinesses,
  summarizeBusiness,
  validateCatalog
} from "../directory-data.js";

test("the committed business catalog is valid and searchable", () => {
  const catalog = loadCatalog();
  const businesses = activeBusinesses(catalog);
  assert.ok(businesses.length > 0);
  assert.equal(findBusiness(catalog, "etib-inc").id, "etib-inc");
  assert.equal(findBusiness(catalog, "1").id, "etib-inc");
  assert.equal(findBusiness(catalog, "999"), null);
  const options = getDirectoryOptions(catalog);
  assert.equal(options.businessCount, businesses.length);
  assert.ok(options.categories.includes("Nonprofit and Community Support"));

});

test("inactive businesses are never returned publicly", () => {
  const catalog = structuredClone(loadCatalog());
  catalog.businesses = [structuredClone(findBusiness(catalog, "etib-inc"))];
  catalog.businesses[0].status = "inactive";
  catalog.businesses[0].featured = { enabled: false, rank: null };
  summarizeBusiness,
  validateCatalog(catalog);
  assert.equal(activeBusinesses(catalog).length, 0);
  assert.equal(searchBusinesses(catalog).length, 0);
  assert.equal(findBusiness(catalog, "etib-inc"), null);
});

test("validation rejects unsafe or conflicting catalog changes", () => {
  const badUrl = structuredClone(loadCatalog());
  badUrl.businesses[0].contact.website = "javascript:alert(1)";
  assert.throws(() => validateCatalog(badUrl), /must use http or https/);

  const duplicate = structuredClone(loadCatalog());
  const second = structuredClone(duplicate.businesses[0]);
  second.name = "Duplicate";
  duplicate.businesses.push(second);
  assert.throws(() => validateCatalog(duplicate), /id must be unique/);

  const incomplete = structuredClone(loadCatalog());
  incomplete.businesses[0].accessibility = "";
  assert.throws(() => validateCatalog(incomplete), /accessibility must be a non-empty string/);
});

test("ETIB organization is in businesses while its podcast and Blind Table Talk are in media", () => {
  const catalog = loadCatalog();
  const businessIds = searchBusinesses(catalog, { group: "business" }).map(b => b.id);
  const mediaIds = searchBusinesses(catalog, { group: "media" }).map(b => b.id);
  assert.ok(businessIds.includes("etib-inc"));
  assert.ok(!mediaIds.includes("etib-inc"));
  for (const id of ["even-though-im-blind-experience-podcast", "blind-table-talk"]) {
    assert.ok(mediaIds.includes(id));
    assert.ok(!businessIds.includes(id));
  }
});

test("every listing has a matching hosted audio description", () => {
  for (const business of activeBusinesses(loadCatalog())) {
    assert.ok(business.description.trim(), business.name);
    assert.equal(business.descriptionAudio.text, business.description, business.name);
    assert.ok(business.descriptionAudio.url.startsWith("/audio/"));
    assert.equal(summarizeBusiness(business).description, business.description);
    assert.equal(summarizeBusiness(business).descriptionAudio, business.descriptionAudio.url);
  }
});

test("accessible experiences have their own exclusive searchable section", () => {
  const catalog = loadCatalog();
  const groups = ["business", "media", "experience"].map(group => searchBusinesses(catalog, { group }).map(b => b.id));
  const [business, media, experiences] = groups;
  for (const id of ["borp-adaptive-sports", "bair-island-aquatic-center", "whitney-museum-whitney-descriptions"]) {
    assert.ok(experiences.includes(id));
    assert.ok(!business.includes(id));
    assert.ok(!media.includes(id));
  }
  assert.equal(new Set(groups.flat()).size, activeBusinesses(catalog).length);
  assert.equal(groups.flat().length, activeBusinesses(catalog).length);
  assert.ok(searchBusinesses(catalog, { group: "experience", query: "Whitney" }).some(b => b.id === "whitney-museum-whitney-descriptions"));
});
