import ts from "typescript-ast";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const names = [
  "App",
  "ControlPanels",
  "ProfilePanels",
  "EmojiPicker",
  "WindowBar",
  "ConnectionPanel",
  "CollaborationPanel",
  "SocialPanels",
  "TaskAdoptionPanel",
  "VerificationPanel",
  "BackupPanel",
  "HelpButton",
  "MessageReceipts",
];
const keys = new Set();
const cjk = /[\u3400-\u9fff]/;
const normalize = (s) => s.replace(/\s+/g, " ").trim();
const apply = process.argv.includes("--apply");
for (const name of names) {
  const path = "src/" + name + ".tsx",
    source = await readFile(path, "utf8");
  const ast = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const transformed = ts.transform(ast, [
    (context) => {
      const f = context.factory;
      const call = (text, values) => {
        keys.add(text);
        return f.createCallExpression(f.createIdentifier("tr"), undefined, [
          f.createStringLiteral(text),
          ...(values ? [values] : []),
        ]);
      };
      function visit(node) {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          ["t", "tr"].includes(node.expression.text)
        ) {
          if (ts.isStringLiteral(node.arguments[0]))
            keys.add(node.arguments[0].text);
          return node;
        }
        if (ts.isJsxText(node) && cjk.test(node.text))
          return f.createJsxExpression(undefined, call(normalize(node.text)));
        if (ts.isTemplateExpression(node) && cjk.test(node.getText(ast))) {
          if (
            !cjk.test(
              node.head.text +
                node.templateSpans.map((s) => s.literal.text).join(""),
            )
          )
            return ts.visitEachChild(node, visit, context);
          const key =
            node.head.text +
            node.templateSpans
              .map((s, i) => "{" + i + "}" + s.literal.text)
              .join("");
          return call(
            key,
            f.createObjectLiteralExpression(
              node.templateSpans.map((s, i) =>
                f.createPropertyAssignment(
                  f.createStringLiteral(String(i)),
                  ts.visitNode(s.expression, visit),
                ),
              ),
            ),
          );
        }
        if (
          (ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node)) &&
          cjk.test(node.text)
        ) {
          if (
            (ts.isPropertyAssignment(node.parent) &&
              node.parent.name === node) ||
            ts.isLiteralTypeNode(node.parent)
          )
            return node;
          let parent = node.parent,
            inFunction = false;
          while (parent) {
            if (ts.isFunctionLike(parent)) {
              inFunction = true;
              break;
            }
            parent = parent.parent;
          }
          keys.add(node.text);
          if (!inFunction) return node; // Static catalogs remain stable data; render them with t().
          const result = call(node.text);
          return ts.isJsxAttribute(node.parent)
            ? f.createJsxExpression(undefined, result)
            : result;
        }
        return ts.visitEachChild(node, visit, context);
      }
      return (node) => ts.visitNode(node, visit);
    },
  ]);
  if (apply) {
    let output = ts.createPrinter().printFile(transformed.transformed[0]);
    if (!source.includes('from "./i18n"'))
      output = 'import { t as tr } from "./i18n";\n' + output;
    await writeFile(path, output);
  }
  transformed.dispose();
}
await mkdir("src/locales", { recursive: true });
await writeFile(
  "src/locales/source-keys.json",
  JSON.stringify([...keys].sort(), null, 2),
);
console.log(JSON.stringify({ keys: keys.size, applied: apply }));
