// Reads release notes from CHANGELOG.md (Keep a Changelog form).

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Returns the text under `## [version]` up to the next `## [` heading, or null if absent. */
export function changelogSection(text, version) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const heading = new RegExp(`^## \\[${escapeRegExp(version)}\\](\\s|$)`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith("## [")) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").trim();
}

/** Lists what is wrong with a section; an empty array means it may be released. */
export function checkSection(body) {
  if (!body || body.trim() === "") return ["The section is empty."];
  const lines = body.split("\n");
  const start = lines.findIndex((l) => /^### Recorded data\s*$/.test(l));
  if (start < 0) return ['The section has no "### Recorded data" subsection.'];
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((l) => l.startsWith("### "));
  const content = (next < 0 ? rest : rest.slice(0, next)).join("\n").trim();
  return content === "" ? ['The "### Recorded data" subsection is empty.'] : [];
}
