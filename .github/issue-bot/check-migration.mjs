// Decides whether the issue bot may apply a new migration to prod unreviewed.
// Prod has no backups, so only additive changes pass: new tables (with RLS on
// and policies on those new tables only), new columns, indexes, views and
// functions. Anything that drops, renames, rewrites data, or changes access
// to existing tables goes to the developer.
//
//   node .github/issue-bot/check-migration.mjs <file.sql>...
// Prints one line per problem and exits 1 if there are any.
import fs from "node:fs";

const banned = [
  [/\bdrop\b/, "drops something"],
  [/\btruncate\b/, "truncates a table"],
  [/\bdelete\s+from\b/, "deletes rows"],
  [/\bupdate\s+[\w."]+\s+set\b/, "updates existing rows"],
  [/\brename\b/, "renames something"],
  [/\balter\s+column\b/, "changes an existing column"],
  [/\b(grant|revoke)\b/, "changes grants"],
  [/\bsecurity\s+definer\b/, "adds a security definer function (bypasses RLS)"],
  [/\balter\s+policy\b/, "changes an existing policy"],
  [/\bdisable\s+row\s+level\s+security\b/, "turns off RLS"],
  [/\b(auth|storage)\./, "touches the auth or storage schema"],
  [/\bprofiles\b/, "touches profiles (where roles live)"],
  [/\brole\b/, "mentions roles"],
  [/\b(trigger|event\s+trigger)\b/, "adds a trigger"],
];

const problems = [];
for (const file of process.argv.slice(2)) {
  const sql = fs
    .readFileSync(file, "utf8")
    .replace(/--.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .toLowerCase()
    // auth.uid() is how every policy finds the signed-in user.
    .replace(/\bauth\.uid\(\)/g, "current_user_id")
    // A foreign key to auth.users only reads it.
    .replace(/\breferences\s+auth\.users\b/g, "references users_fk");

  for (const [pattern, what] of banned) {
    if (pattern.test(sql)) problems.push(`${file}: ${what}`);
  }

  const name = String.raw`(?:public\.)?"?(\w+)"?`;
  const created = new Set(
    [...sql.matchAll(new RegExp(String.raw`create\s+table\s+(?:if\s+not\s+exists\s+)?${name}`, "g"))].map((m) => m[1]),
  );
  const rlsOn = new Set(
    [...sql.matchAll(new RegExp(String.raw`alter\s+table\s+${name}\s+enable\s+row\s+level\s+security`, "g"))].map((m) => m[1]),
  );
  for (const table of created) {
    if (!rlsOn.has(table)) problems.push(`${file}: new table ${table} does not enable row level security`);
  }
  for (const m of sql.matchAll(new RegExp(String.raw`create\s+policy\s+(?:"[^"]*"|\w+)\s+on\s+${name}`, "g"))) {
    if (!created.has(m[1])) problems.push(`${file}: adds a policy to existing table ${m[1]}`);
  }
  for (const m of sql.matchAll(new RegExp(String.raw`alter\s+table\s+${name}\s+enable\s+row\s+level\s+security`, "g"))) {
    if (!created.has(m[1])) problems.push(`${file}: changes RLS on existing table ${m[1]}`);
  }
}

for (const p of problems) console.log(p);
process.exit(problems.length ? 1 : 0);
