interface MatchRule { id: string; pattern: string; regex: boolean }
self.onmessage = (event: MessageEvent<{ id: number; text: string; rules: MatchRule[] }>) => {
  const { id, text, rules } = event.data;
  const matches: Array<{ ruleId: string; end: number }> = [];
  const errors: Array<{ ruleId: string; message: string }> = [];
  for (const rule of rules) {
    try {
      const beginning = matches.length;
      if (rule.regex) {
        const expression = new RegExp(rule.pattern, "gu");
        for (const match of text.matchAll(expression)) {
          if (!match[0].length) continue;
          matches.push({ ruleId: rule.id, end: match.index + match[0].length });
          if (matches.length - beginning >= 256) break;
        }
      } else {
        let start = 0;
        for (;;) {
          const index = text.indexOf(rule.pattern, start);
          if (index < 0 || !rule.pattern.length) break;
          matches.push({ ruleId: rule.id, end: index + rule.pattern.length });
          start = index + rule.pattern.length;
          if (matches.length - beginning >= 256) break;
        }
      }
      if (matches.length - beginning >= 256) errors.push({ ruleId: rule.id, message: "单条规则匹配达到256项预算，请缩小匹配范围。" });
    } catch (error) { errors.push({ ruleId: rule.id, message: String(error) }); }
  }
  matches.sort((left, right) => left.end - right.end || left.ruleId.localeCompare(right.ruleId));
  self.postMessage({ id, matches, errors });
};
export {};
