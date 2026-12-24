// The two places to pick a board template: the header's menu, and the card on an empty board.
import { useId, type CSSProperties } from 'react';

import { ui } from '../ui';
import { HeaderMenu, hintStyle, holdKeys } from './HeaderMenu';
import { TEMPLATES, type Template } from './templates';

const ITEMS = TEMPLATES.map(({ id, name, description }) => ({
  key: id,
  label: name,
  hint: description,
}));

export function TemplateMenu({ onPick }: { onPick: (template: Template) => void }) {
  return (
    <HeaderMenu
      label="Templates"
      groupLabel="Add a template"
      width={220}
      items={ITEMS}
      onPick={(id) => {
        const template = TEMPLATES.find((entry) => entry.id === id);
        if (template) onPick(template);
      }}
    />
  );
}

export function TemplateCard({ onPick }: { onPick: (template: Template) => void }) {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} style={cardStyle} onKeyDown={holdKeys}>
      <strong id={titleId}>Start with a template</strong>
      {TEMPLATES.map((template) => (
        <button
          key={template.id}
          type="button"
          style={{ ...ui.secondaryButton, textAlign: 'left' }}
          onClick={() => onPick(template)}
        >
          {template.name}
          <span style={hintStyle}>{template.description}</span>
        </button>
      ))}
    </div>
  );
}

const cardStyle: CSSProperties = {
  pointerEvents: 'auto',
  width: '100%',
  maxWidth: 320,
  maxHeight: '100%',
  overflowY: 'auto',
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 14,
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};
