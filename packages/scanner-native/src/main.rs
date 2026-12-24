// SPDX-License-Identifier: Apache-2.0
use oxc_allocator::Allocator;
use oxc_ast::ast::{CallExpression, Expression, ImportExpression};
use oxc_ast_visit::{Visit, utf8_to_utf16::Utf8ToUtf16, walk};
use oxc_parser::Parser;
use oxc_span::SourceType;
use std::io::{self, Read};

type Row = (u32, u32, u8);
#[derive(Default)]
struct Index(Vec<Row>);
impl<'a> Visit<'a> for Index {
    // TypeScript includes dynamic imports in its call-expression traversal.
    fn visit_import_expression(&mut self, expr: &ImportExpression<'a>) {
        self.0.push((expr.span.start, expr.span.end, 1));
        walk::walk_import_expression(self, expr);
    }
    fn visit_call_expression(&mut self, call: &CallExpression<'a>) {
        // 0 optional call, 1 direct call, 2 possible direct soft assertion.
        // TypeScript still resolves the binding and checks argument semantics.
        let kind = if call.optional {
            0
        } else {
            match call.callee.get_inner_expression() {
                // Computed names always reach the original semantic checks.
                Expression::ComputedMemberExpression(_) => 3,
                Expression::StaticMemberExpression(m) => match m.property.name.as_str() {
                    "soft" if !m.optional => 2,
                    "wait" | "waitForTimeout" => 4,
                    "goto" | "waitForURL" | "reload" | "goBack" | "goForward"
                    | "waitForLoadState" => 5,
                    "getByRole" | "getByLabel" | "getByPlaceholder" | "findByRole" => 6,
                    "click"
                    | "dblclick"
                    | "tap"
                    | "fill"
                    | "clear"
                    | "type"
                    | "press"
                    | "pressSequentially"
                    | "check"
                    | "uncheck"
                    | "setChecked"
                    | "selectOption"
                    | "setInputFiles"
                    | "hover"
                    | "focus"
                    | "dragTo"
                    | "drop"
                    | "dispatchEvent"
                    | "scrollIntoViewIfNeeded"
                    | "selectText" => 7,
                    "serial" | "configure" => 8,
                    name if name.starts_with("to")
                        && name.as_bytes().get(2).is_some_and(u8::is_ascii_uppercase) =>
                    {
                        9
                    }
                    _ => 1,
                },
                _ => 1,
            }
        };
        self.0.push((call.span.start, call.span.end, kind));
        walk::walk_call_expression(self, call);
    }
}
fn index(ext: &str, text: &str) -> Option<Vec<Row>> {
    let allocator = Allocator::default();
    let kind = SourceType::from_path(format!("source.{ext}")).ok()?;
    let mut parsed = Parser::new(&allocator, text, kind).parse();
    if parsed.fatal_error || parsed.is_flow_language || !parsed.diagnostics.is_empty() {
        return None;
    }
    Utf8ToUtf16::new(text).convert_program(&mut parsed.program);
    let mut index = Index::default();
    index.visit_program(&parsed.program);
    Some(index.0)
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Only pinned input bytes, no project paths, config discovery or imports.
    let batch: Vec<(String, String)> = serde_json::from_reader(io::stdin().take(16 * 1024 * 1024))?;
    let rows: Vec<_> = batch.iter().map(|(ext, text)| index(ext, text)).collect();
    serde_json::to_writer(io::stdout(), &rows)?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preorder_unicode_and_optional() {
        let rows = index("ts", "'😀'; outer(expect.soft(1), x?.())").unwrap();
        assert_eq!(rows, vec![(6, 34, 1), (12, 26, 2), (28, 33, 0)]);
    }
    #[test]
    fn import_with_nested_call() {
        assert_eq!(
            index("ts", "import(path())"),
            Some(vec![(0, 14, 1), (7, 13, 1)])
        );
    }
    #[test]
    fn dispatch() {
        let calls = index("ts", "x.wait(1); x['goto'](); x.click?.(); x.toHaveText(); x.getByRole(); x.serial(); x.goto()").unwrap();
        assert_eq!(
            calls.iter().map(|row| row.2).collect::<Vec<_>>(),
            [4, 3, 0, 9, 6, 8, 5]
        );
    }
    #[test]
    fn syntax_errors_require_fallback() {
        assert_eq!(index("ts", "test.only("), None);
    }
}
