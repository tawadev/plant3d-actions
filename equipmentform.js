// What a save in the equipment Properties pane changes. Kept free of the page so it can be tested.

export const IDENTITY = ["Tag", "Type", "Number", "Area"];

export const domainName = (domain) => (domain === "Piping" ? "3D model" : "P&ID");

/** "ModelNumber" -> "Model number"; names that already have spaces are left alone. */
export function fieldLabel(name) {
  if (name.includes(" ")) return name;
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(" ");
  return words.map((w, i) => (i && !/^[A-Z]{2,}$/.test(w) ? w.toLowerCase() : w)).join(" ");
}

export const valuesOf = (record) => Object.fromEntries(record.fields.map((f) => [f.name, f.value]));

/**
 * Keeps the tag in step while it reads Type-Number (P-001): changing Type or Number rewrites the
 * tag, and changing the tag rewrites Type and Number. A tag in any other form is left alone.
 * Returns the fields to set besides the one the user changed.
 */
export function syncIdentity(values, name, value) {
  const { Tag = "", Type = "", Number: num = "" } = values;
  if (!Type || !num || Tag !== `${Type}-${num}`) return {};
  if (name === "Type" || name === "Number") {
    const type = name === "Type" ? value : Type;
    const number = name === "Number" ? value : num;
    return type && number ? { Tag: `${type}-${number}` } : {};
  }
  if (name === "Tag") {
    const m = value.match(/^(.+)-([^-]+)$/);
    return m ? { Type: m[1], Number: m[2] } : {};
  }
  return {};
}

/**
 * The records a save changes. `edits` holds the new values for item.records[index]. With `mirror`,
 * identity fields are also set on the equipment's records in the other database.
 * Returns { changes (for p3d_set_equipment_properties), lines (to confirm with the user) }.
 */
export function buildChanges(item, index, edits, mirror) {
  const main = item.records[index];
  const targets = [main];
  if (mirror) targets.push(...item.records.filter((r) => r.domain !== main.domain));
  const changes = [], lines = [];
  for (const record of targets) {
    const old = valuesOf(record);
    const editable = new Set(record.fields.filter((f) => f.editable).map((f) => f.name));
    const properties = {};
    for (const [name, value] of Object.entries(edits)) {
      if (record !== main && !IDENTITY.includes(name)) continue;
      if (!editable.has(name) || old[name] === value.trim()) continue;
      properties[name] = value.trim();
      lines.push(`${domainName(record.domain)}: ${fieldLabel(name)}: ${old[name] || "(empty)"} → ${value.trim() || "(empty)"}`);
    }
    if (Object.keys(properties).length) changes.push({ domain: record.domain, rowId: record.rowId, properties });
  }
  return { changes, lines };
}
