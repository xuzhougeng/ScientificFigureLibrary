// Inspect authored dependencies, not the generated dist bundle. No network or user state.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const runtime = file => /^(src|app)\//u.test(file);
const entrypoints = new Map([
  ["src/index.ts", ["src/server.ts", "src/local/launch.ts", "src/metadata-cli.ts", "src/session-cli.ts"]],
  ["src/metadata-cli.ts", []],
  ["src/session-cli.ts", []],
  ["src/local/launch.ts", ["src/server.ts", "src/local/http.ts"]], // --local --stdio serves both
  ["src/server.ts", ["src/mcp-adapter.ts"]],
  ["src/mcp-adapter.ts", []],
  ["src/local/http.ts", []],
]);

/** Erased imports are useful to navigate but cannot initialize a module. */
export function dependencies(file, source) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const edges = [];
  function record(specifier, typeOnly) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return;
    const name = specifier.text;
    const target = name.startsWith(".") ? path.posix.join(path.posix.dirname(file), name) : name;
    edges.push({ target, typeOnly });
  }
  function visit(n) {
    if (ts.isImportDeclaration(n)) {
      const clause = n.importClause;
      const bindings = clause?.namedBindings;
      record(n.moduleSpecifier, !!(clause?.isTypeOnly || (!clause?.name && bindings &&
        ts.isNamedImports(bindings) && bindings.elements.length && bindings.elements.every(e => e.isTypeOnly))));
    } else if (ts.isExportDeclaration(n)) {
      const clause = n.exportClause;
      record(n.moduleSpecifier, n.isTypeOnly || !!(clause && ts.isNamedExports(clause) &&
        clause.elements.length && clause.elements.every(e => e.isTypeOnly)));
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      record(n.arguments[0], false);
    } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) {
      record(n.argument.literal, true);
    }
    ts.forEachChild(n, visit);
  }
  visit(ast);
  return edges;
}

export function architectureErrors(graph) {
  graph = resolveSourceEdges(graph);
  const errors = new Set();
  const seen = new Set(), active = new Set(), trail = [];
  function checkCycles(file) {
    if (active.has(file)) {
      errors.add("Runtime cycle: " + [...trail.slice(trail.indexOf(file)), file].join(" -> "));
      return;
    }
    if (seen.has(file)) return;
    seen.add(file); active.add(file); trail.push(file);
    for (const { target, typeOnly } of graph.get(file) ?? []) {
      if (!typeOnly && graph.has(target) && runtime(target)) checkCycles(target);
    }
    trail.pop(); active.delete(file);
  }
  for (const [file, edges] of graph) {
    if (!runtime(file)) continue;
    checkCycles(file);
    for (const { target, typeOnly } of edges) {
      if (graph.has(target) && !runtime(target)) errors.add(`Product imports development code: ${file} -> ${target}`);
      if (!file.startsWith("src/")) continue;
      if (target.startsWith("app/")) errors.add(`Backend imports UI: ${file} -> ${target}`);
      if (entrypoints.has(target) && !entrypoints.get(file)?.includes(target)) errors.add(`Imports an outer adapter: ${file} -> ${target}`);
      if (!typeOnly && target.startsWith("@modelcontextprotocol/") &&
          (!["src/index.ts", "src/local/launch.ts", "src/server.ts", "src/mcp-adapter.ts"].includes(file) || target.includes("/client/"))) {
        errors.add(`Backend SDK runtime outside server adapter: ${file} -> ${target}`);
      }
    }
  }
  // Check the closure, not just app's direct imports: a shared pure module must
  // not start pulling Node into both Vite clients through an intermediate file.
  function forbidReachable(roots, forbidden, label) {
    const reached = new Set();
    function check(file, via) {
      if (reached.has(file)) return;
      reached.add(file);
      for (const { target, typeOnly } of graph.get(file) ?? []) {
        if (typeOnly) continue;
        if (forbidden(target)) errors.add(label + ": " + [...via, file, target].join(" -> "));
        else if (graph.has(target)) check(target, [...via, file]);
      }
    }
    for (const file of roots) check(file, []);
  }
  forbidReachable([...graph.keys()].filter(f => f.startsWith("app/")),
    f => isBuiltin(f) || entrypoints.has(f), "Browser reaches server runtime");
  forbidReachable(["src/search-ranking.ts", "src/validation-state.ts"],
    f => isBuiltin(f) || entrypoints.has(f), "Pure domain rule reaches server runtime");
  forbidReachable(["src/public-catalog-provider.ts", "src/module-catalog.ts", "src/user-library.ts"],
    f => f === "src/catalog.ts" || f === "src/versioned-library.ts", "Independent source loads another store");
  return [...errors].sort();
}

// NodeNext permits an emitted .js specifier for an authored .ts file. Keep
// real JS files authoritative and never invent a link to a missing file.
function resolveSourceEdges(graph) {
  return new Map([...graph].map(([file, edges]) => [file, edges.map(edge => {
    if (graph.has(edge.target)) return edge;
    const source = edge.target.replace(/\.(c|m)?js$/u, (_, prefix) => "." + (prefix ?? "") + "ts");
    return graph.has(source) ? { ...edge, target: source } : edge;
  })]));
}

if (process.argv[1] && existsSync(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const root = path.resolve(import.meta.dirname, "..");
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\0").filter(f => /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(f) && existsSync(path.join(root, f)));
  const graph = new Map(files.sort().map(f => [f, dependencies(f, readFileSync(path.join(root, f), "utf8"))]));
  const errors = architectureErrors(graph);
  if (process.argv.includes("--json")) console.log(JSON.stringify(Object.fromEntries(resolveSourceEdges(graph)), null, 2));
  else console.log(`Architecture: ${graph.size} authored JS/TS files; ${[...graph.keys()].filter(runtime).length} product files; ${errors.length} violations.`);
  if (errors.length) { console.error(errors.join("\n")); process.exitCode = 1; }
}
