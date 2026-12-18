import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

// Follow source imports only. Asset URLs and the browser's dynamically loaded
// scripts do not participate in static module initialization.
const sources = new Set(readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter(file => file.endsWith(".ts") && !file.endsWith(".d.ts"))
  .map(file => file.replaceAll("\\", "/").slice(0, -3)));

function dependencies(file: string) {
  const source = ts.createSourceFile(file + ".ts", readFileSync(`src/${file}.ts`, "utf8"), ts.ScriptTarget.Latest);
  const imports: string[] = [];
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    const specifier = node.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith(".")) continue;
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      if (clause?.isTypeOnly || (!clause?.name && named && ts.isNamedImports(named)
        && named.elements.length && named.elements.every(entry => entry.isTypeOnly))) continue;
    } else {
      const named = node.exportClause;
      if (node.isTypeOnly || (named && ts.isNamedExports(named)
        && named.elements.length && named.elements.every(entry => entry.isTypeOnly))) continue;
    }
    const path = posix.join(posix.dirname(file), specifier.text).replace(/\.[jt]s$/, "");
    if (sources.has(path)) imports.push(path);
    else if (sources.has(path + "/index")) imports.push(path + "/index");
  }
  return imports;
}

const graph = new Map([...sources].map(file => [file, dependencies(file)]));

it("keeps shared code independent of features and browser entry points out of library imports", () => {
  const violations: string[] = [];
  for (const [file, dependencies] of graph) {
    for (const dependency of dependencies) {
      if ((file.startsWith("shared/") && !dependency.startsWith("shared/"))
        || /^(background|content|options|pdf|popup|vocabulary)\/index$/.test(dependency)
        || (!file.startsWith("background/") && dependency.startsWith("background/"))) {
        violations.push(`${file} -> ${dependency}`);
      }
    }
  }
  expect(violations).toEqual([]);
});

it("has no cycles in static runtime imports", () => {
  const complete = new Set<string>();
  const path: string[] = [];
  function visit(file: string): void {
    if (complete.has(file)) return;
    const start = path.indexOf(file);
    if (start >= 0) throw new Error([...path.slice(start), file].join(" -> "));
    path.push(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency);
    path.pop();
    complete.add(file);
  }
  for (const file of graph.keys()) visit(file);
});
