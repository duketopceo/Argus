import { stat } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
export async function rewriteReadOnlySpecifiers(code, configFile, ts) {
    const parsed = ts.createSourceFile('argus-config.mjs', code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
    const specifiers = new Map();
    const add = (literal) => {
        if (literal !== undefined)
            specifiers.set(literal.getStart(parsed), literal);
    };
    const visit = (node) => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
            if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
                add(node.moduleSpecifier);
            }
        }
        else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const arg = node.arguments[0];
            if (arg !== undefined && ts.isStringLiteral(arg))
                add(arg);
        }
        ts.forEachChild(node, visit);
    };
    visit(parsed);
    const isFile = async (candidate) => {
        try {
            return (await stat(candidate)).isFile();
        }
        catch {
            return false;
        }
    };
    const resolveSpecifier = async (specifier) => {
        if (specifier.startsWith('node:') ||
            specifier.startsWith('file:') ||
            specifier.startsWith('data:') ||
            isBuiltin(specifier)) {
            return undefined;
        }
        if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
            const base = resolve(dirname(configFile), specifier);
            const ext = extname(base);
            const candidates = [base];
            if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
                const stem = base.slice(0, -ext.length);
                candidates.push(`${stem}.ts`, `${stem}.mts`, `${stem}.cts`);
            }
            else if (ext === '') {
                for (const suffix of ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json']) {
                    candidates.push(`${base}${suffix}`);
                }
                for (const index of [
                    'index.ts',
                    'index.mts',
                    'index.js',
                    'index.mjs',
                    'index.cjs',
                    'index.json',
                ]) {
                    candidates.push(join(base, index));
                }
            }
            for (const candidate of candidates) {
                if (await isFile(candidate))
                    return pathToFileURL(candidate).href;
            }
            throw new Error(`config import not found: ${specifier}`);
        }
        return pathToFileURL(createRequire(resolve(configFile)).resolve(specifier)).href;
    };
    const edits = [];
    for (const literal of specifiers.values()) {
        const replacement = await resolveSpecifier(literal.text);
        if (replacement === undefined)
            continue;
        edits.push({
            start: literal.getStart(parsed),
            end: literal.getEnd(),
            replacement: JSON.stringify(replacement),
        });
    }
    edits.sort((a, b) => b.start - a.start);
    let rewritten = code;
    for (const edit of edits) {
        rewritten = rewritten.slice(0, edit.start) + edit.replacement + rewritten.slice(edit.end);
    }
    return rewritten;
}
