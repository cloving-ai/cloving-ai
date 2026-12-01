import ts from "typescript";
import type { EffectFinding } from "./effects.ts";

const solidTable = /\bsolid_[a-z]\w*\b(?!\.)/;

export function inspectSolidTables(
  program: ts.Program,
  files: readonly string[],
): EffectFinding[] {
  const findings: EffectFinding[] = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`missing-solid-table-source: ${file}`);
    if (source.isDeclarationFile) continue;
    const visit = (node: ts.Node): void => {
      if (tableText(node))
        findings.push({
          rule: "solid-objects-table",
          file,
          line:
            source.getLineAndCharacterOfPosition(node.getStart(source)).line +
            1,
        });
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}

function tableText(node: ts.Node): boolean {
  if (
    !ts.isStringLiteralLike(node) &&
    !ts.isTemplateHead(node) &&
    !ts.isTemplateMiddle(node) &&
    !ts.isTemplateTail(node)
  )
    return false;
  return solidTable.test(node.text);
}
