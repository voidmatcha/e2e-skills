---
name: playwright-thin-rules
description: Apply a compact checklist for stable Playwright locators, meaningful assertions, readable specs, and verified delivery alongside the official generator.
---

# Playwright thin rules

- [ ] Prefer locators by role and accessible name, associated label, configured test id, or visible text; use observed semantics so controls stay identifiable.
- [ ] Never select by CSS id or styling class, including attribute-selector equivalents; presentation details do not identify user behaviour.
- [ ] Scope repeated text through a meaningful ancestor or filter; this identifies intent without relying on element order.
- [ ] Use `.nth()`, `.first()`, or `.last()` only with `// JUSTIFIED: <reason>` immediately above the locator explaining why position is required; ordering otherwise hides ambiguity.
- [ ] Await Playwright actions and retrying web-first assertions; this keeps steps ordered and lets asynchronous outcomes settle.
- [ ] Assert the promised outcome or ARIA state. Never use `toHaveClass` or styling classes to prove state. If promised, check initial focus before filling and verify filter selection directly.
- [ ] For explicit ownership or filter boundaries, verify an unaffected witness outside the boundary stays unchanged. For a partial update, reread the record and check both the change and a known value the contract preserves when omitted. Use a safe observable for hidden fields.
- [ ] Wait for an observable condition, never a hard sleep or `waitForTimeout`; readiness varies across machines.
- [ ] Reject locator truthiness and constant assertions like `expect(true)`. Match promised quantities exactly. For bulk actions, use multiple distinct items when allowed and verify which changed. For removal, prove prior presence. If the list reloads, wait for updated rows or a successful empty state first. Check absence, survivors and any promised form value.
- [ ] Match each test title to its approved scenario name; resolve unclear or generic names in the plan before generation, rather than silently renaming scenarios.
- [ ] Follow the official generator layout: one test per spec file, a filesystem-friendly scenario filename, and a describe matching the top-level plan item; keep scenarios independent.
- [ ] Return generated files to the parent for origin checks, scanner gate and approved scoped execution; leave failure diagnosis and the bounded repair loop to the parent under SKILL.md section 5.
