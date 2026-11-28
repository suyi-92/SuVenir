import React from 'react';
import { Check } from 'lucide-react';
import { Badge, Button } from '@sukit/primitives';
import type { AskUserQuestion, ConversationItem, UserQuestionAnswer } from '../types.ts';

export function UserInputRequestCard({
  item,
  highlighted,
  isTurnRunning,
  busy,
  onSubmit,
}: {
  item: Extract<ConversationItem, { kind: 'userInputRequest' }>;
  highlighted: boolean;
  isTurnRunning: boolean;
  busy: boolean;
  onSubmit: (
    requestId: string,
    answers: UserQuestionAnswer[],
    skipped: boolean,
  ) => Promise<void>;
}) {
  const [selectedMap, setSelectedMap] = React.useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const q of item.questions) {
      if (!q.multiSelect && q.options.length > 0) {
        const rec = q.options.find(
          (o) => o.label.includes('推荐') || /recommended/i.test(o.label),
        );
        init[q.id] = [rec ? rec.label : q.options[0]!.label];
      } else {
        init[q.id] = [];
      }
    }
    return init;
  });
  const [customMap, setCustomMap] = React.useState<Record<string, string>>({});

  if (item.skipped) {
    return (
      <div
        className="sudex-item-wrap sudex-approval-receipt"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
        data-testid="sudex-ask-user-receipt"
      >
        <Badge tone="neutral">已跳过提问</Badge>
        <span className="sudex-approval-receipt-text">
          {`${item.title}（已交由 SuDex 自行决策）`}
        </span>
      </div>
    );
  }

  if (item.answers && item.answers.length > 0) {
    const summaryText = item.answers
      .flatMap((a) => [
        ...a.selectedOptions,
        ...(a.customText && a.customText.trim() ? [`补充：${a.customText.trim()}`] : []),
      ])
      .join(' · ');
    return (
      <div
        className="sudex-item-wrap sudex-approval-receipt"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
        data-testid="sudex-ask-user-receipt"
      >
        <Badge tone="positive">已确认选项</Badge>
        <span className="sudex-approval-receipt-text">
          {summaryText ? `${item.title}：${summaryText}` : item.title}
        </span>
      </div>
    );
  }

  if (item.cancelled || !isTurnRunning) {
    return (
      <div
        className="sudex-item-wrap sudex-approval-receipt"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
        data-testid="sudex-ask-user-receipt"
      >
        <Badge tone="neutral">已取消</Badge>
        <span className="sudex-approval-receipt-text">{item.title}</span>
      </div>
    );
  }

  const toggleOption = (q: AskUserQuestion, label: string) => {
    setSelectedMap((prev) => {
      const cur = prev[q.id] ?? [];
      if (q.multiSelect) {
        const next = cur.includes(label)
          ? cur.filter((v) => v !== label)
          : [...cur, label];
        return { ...prev, [q.id]: next };
      }
      return { ...prev, [q.id]: [label] };
    });
  };

  const handleConfirm = () => {
    const answers: UserQuestionAnswer[] = item.questions.map((q) => {
      const sel = selectedMap[q.id] ?? [];
      const custom = (customMap[q.id] ?? '').trim();
      return {
        questionId: q.id,
        selectedOptions: sel,
        customText: custom ? custom : null,
      };
    });
    void onSubmit(item.requestId, answers, false);
  };

  return (
    <div
      className="sudex-item-wrap"
      data-sudex-item-id={item.id}
      data-highlighted={highlighted ? 'true' : undefined}
      data-testid="sudex-ask-user-card"
    >
      <div className="sudex-ask-card">
        <div className="sudex-ask-head">
          <span className="sudex-ask-title">{item.title}</span>
          <Badge tone="info">{`共 ${item.questions.length} 题`}</Badge>
        </div>

        <div className="sudex-ask-question-list">
          {item.questions.map((q, qIdx) => {
            const selected = selectedMap[q.id] ?? [];
            return (
              <div
                key={q.id}
                className="sudex-ask-question-block"
                data-testid={`sudex-ask-question-${qIdx}`}
              >
                <div className="sudex-ask-question-title-row">
                  {q.header ? (
                    <span className="sudex-ask-q-header-pill">{q.header}</span>
                  ) : null}
                  <span className="sudex-ask-q-mode-hint">
                    {q.multiSelect ? '可多选' : '单选'}
                  </span>
                </div>
                <div className="sudex-ask-q-text">{q.question}</div>
                <div className="sudex-ask-options">
                  {q.options.map((opt, oIdx) => {
                    const isSelected = selected.includes(opt.label);
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        className="sudex-ask-option-btn"
                        data-selected={isSelected ? 'true' : undefined}
                        disabled={busy}
                        onClick={() => toggleOption(q, opt.label)}
                        data-testid={`sudex-ask-opt-${qIdx}-${oIdx}`}
                      >
                        <span
                          className="sudex-ask-option-indicator"
                          data-multi={q.multiSelect ? 'true' : undefined}
                          aria-hidden="true"
                        >
                          {isSelected ? <Check size={10} strokeWidth={2.6} /> : null}
                        </span>
                        <span className="sudex-ask-option-copy">
                          <span className="sudex-ask-option-label">{opt.label}</span>
                          {opt.description ? (
                            <span className="sudex-ask-option-desc">{opt.description}</span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  className="sudex-ask-custom-input"
                  placeholder="补充说明或其他要求（可选）…"
                  disabled={busy}
                  value={customMap[q.id] ?? ''}
                  onChange={(e) =>
                    setCustomMap((prev) => ({ ...prev, [q.id]: e.target.value }))
                  }
                  data-testid={`sudex-ask-custom-${qIdx}`}
                />
              </div>
            );
          })}
        </div>

        <div className="sudex-ask-footer">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void onSubmit(item.requestId, [], true)}
            data-testid="sudex-ask-skip-btn"
          >
            跳过（交由 SuDex 决定）
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            onClick={handleConfirm}
            data-testid="sudex-ask-submit-btn"
          >
            提交确认
          </Button>
        </div>
      </div>
    </div>
  );
}
