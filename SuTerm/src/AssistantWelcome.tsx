import { type ReactNode } from "react";
import { Button } from "@sukit/core";
import { Sparkles } from "lucide-react";

export interface AssistantWelcomeSuggestion {
  id: string;
  icon?: ReactNode;
  title: string;
  description?: string;
  disabled?: boolean;
  onSelect(): void;
}

export interface AssistantWelcomeProps {
  icon?: ReactNode;
  title: string;
  subtitle: string;
  disabled?: boolean;
  statusBadges?: readonly string[];
  suggestions?: readonly AssistantWelcomeSuggestion[];
}

export function AssistantWelcome({
  icon,
  title,
  subtitle,
  disabled,
  statusBadges,
  suggestions,
}: AssistantWelcomeProps) {
  return (
    <div className="ai-assistant-welcome">
      <div className="ai-assistant-welcome-head">
        <span className="ai-assistant-welcome-mark" aria-hidden="true">
          {icon ?? <Sparkles size={15} />}
        </span>
        <h3 className="ai-assistant-welcome-title">{title}</h3>
        <p className="ai-assistant-welcome-subtitle">{subtitle}</p>
        {statusBadges && statusBadges.length > 0 && (
          <div className="ai-assistant-welcome-badges" aria-label="当前就绪状态">
            {statusBadges.map((badge, index) => (
              <span key={`${index}:${badge}`} className="ai-assistant-welcome-badge" title={badge}>
                {badge}
              </span>
            ))}
          </div>
        )}
      </div>
      {suggestions && suggestions.length > 0 && (
        <div className="ai-assistant-welcome-list" role="group" aria-label="快捷启动建议">
          {suggestions.map(item => (
            <div key={item.id} className="ai-assistant-welcome-card">
              <Button
                type="button"
                variant="secondary"
                fullWidth
                disabled={Boolean(disabled || item.disabled)}
                onClick={item.onSelect}
              >
                <span className="ai-assistant-welcome-card-inner">
                  {item.icon && (
                    <span className="ai-assistant-welcome-card-icon" aria-hidden="true">
                      {item.icon}
                    </span>
                  )}
                  <span className="ai-assistant-welcome-card-body">
                    <span className="ai-assistant-welcome-card-title">{item.title}</span>
                    {item.description && (
                      <span className="ai-assistant-welcome-card-desc">{item.description}</span>
                    )}
                  </span>
                </span>
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
