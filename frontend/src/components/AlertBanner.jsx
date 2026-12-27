import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
} from 'lucide-react';

export default function AlertBanner({
  severity = 'info',
  title,
  message,
  children,
}) {
  const iconMap = {
    error: <AlertCircle size={18} className="alert-icon" />,
    warning: <AlertTriangle size={18} className="alert-icon" />,
    success: <CheckCircle2 size={18} className="alert-icon" />,
    info: <Info size={18} className="alert-icon" />,
  };

  return (
    <div className={`alert alert-${severity}`} role="alert">
      {iconMap[severity] || iconMap.info}
      <div className="alert-content">
        {title && <div className="alert-title">{title}</div>}
        {message && <div>{message}</div>}
        {children}
      </div>
    </div>
  );
}
