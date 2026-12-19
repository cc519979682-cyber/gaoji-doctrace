import type React from 'react';
import { t } from '../lib/i18n';
import * as I from './icons';

/** 统一提示条（组件标准 · 提示条）：图标 + 粗体一句话 + 补充 + 最多一个操作 + 可选关闭 */
export function Notice({ tone = 'info', title, children, action, onClose, closeLabel, className, role }: {
  tone?: 'info' | 'warn' | 'err' | 'ok'; title?: React.ReactNode; children?: React.ReactNode; action?: React.ReactNode;
  onClose?: () => void; closeLabel?: string; className?: string; role?: string;
}) {
  const icon = tone === 'warn' ? <I.IconWarn /> : tone === 'err' ? <I.IconErr /> : tone === 'ok' ? <I.IconOk /> : <I.IconInfo />;
  return (
    <div className={`nt ${tone} ${className || ''}`} role={role || (tone === 'err' ? 'alert' : 'status')}>
      <span className="nt-ic" aria-hidden="true">{icon}</span>
      <div className="nt-tx">{title && <b>{title}</b>}{children && <span>{children}</span>}</div>
      {(action || onClose) && (
        <div className="nt-acts">
          {action}
          {onClose && <button type="button" className="icon-btn" onClick={onClose} title={closeLabel || t('知道了')} aria-label={closeLabel || t('知道了')}><I.IconX /></button>}
        </div>
      )}
    </div>
  );
}
