/** Проверяет границы пакетов и циклы статических зависимостей без запуска приложения. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import ts from "typescript";

// Внутренние функции имеют собственный бюджет. Учитываем также ветвления JSX.
function checkBranches(node, tree, limit) {
  let branches = 0;
  function count(child) {
    if (child !== node && ts.isFunctionLike(child)) return;
    if (
      ts.isIfStatement(child) ||
      ts.isConditionalExpression(child) ||
      ts.isCaseClause(child) ||
      ts.isIterationStatement(child, false) ||
      ts.isCatchClause(child) ||
      (ts.isBinaryExpression(child) &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(child.operatorToken.kind))
    )
      branches++;
    ts.forEachChild(child, count);
  }
  count(node);
  const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  assert(
    branches <= limit,
    `${tree.fileName}:${line} — ${branches} ветвлений при лимите ${limit}`,
  );
}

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
      if (ts.isFunctionLike(node))
        checkBranches(node, tree, workspace === "packages/sdk" ? 30 : 40);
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

for (const path of readdirSync("tests/browser", { recursive: true })) {
  if (!path.endsWith(".mjs")) continue;
  const file = resolve("tests/browser", path);
  const tree = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  function visit(node) {
    if (ts.isFunctionLike(node)) checkBranches(node, tree, 20);
    ts.forEachChild(node, visit);
  }
  visit(tree);
}
