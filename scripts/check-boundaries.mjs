/** Проверяет границы пакетов и циклы статических зависимостей без запуска приложения. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import ts from "typescript";

for (const workspace of ["apps/web", "packages/sdk"]) {
  const root = resolve(workspace, "src");
  const { dependencies } = JSON.parse(
    readFileSync(resolve(workspace, "package.json"), "utf8"),
  );
  const files = readdirSync(root, { recursive: true })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => resolve(root, file));
  const graph = new Map(files.map((file) => [file, new Set()]));
  for (const file of files) {
    const tree = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
    );
    function visit(node) {
      const dynamic =
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          node.expression.getText(tree) === "require");
      const spec = dynamic
        ? node.arguments[0]
        : ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
          ? node.moduleSpecifier
          : undefined;
      if (spec) {
        assert(
          ts.isStringLiteralLike(spec),
          file + " — путь импорта должен быть явным",
        );
        const name = spec.text.split("?")[0];
        if (name.startsWith(".")) {
          const target = resolve(dirname(file), name);
          assert(target.startsWith(root + sep), file + " → " + name);
          const dependency = [
            target,
            target + ".ts",
            target + ".tsx",
            target + "/index.ts",
            target + "/index.tsx",
          ].find((path) => graph.has(path));
          if (
            dependency &&
            !dynamic &&
            !node.isTypeOnly &&
            !node.importClause?.isTypeOnly
          )
            graph.get(file).add(dependency);
        } else {
          assert(
            Object.keys(dependencies).some(
              (pkg) => name === pkg || name.startsWith(pkg + "/"),
            ),
            file + " → " + name,
          );
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  const done = new Set();
  function check(file, path = []) {
    if (done.has(file)) return;
    assert(
      !path.includes(file),
      "Цикл импортов: " + [...path, file].join(" → "),
    );
    for (const next of graph.get(file)) check(next, [...path, file]);
    done.add(file);
  }
  for (const file of files) check(file);
}
