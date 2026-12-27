import React from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Upload,
} from 'lucide-react';
import { humanizeStatus } from '../utils/formatters';

export function StatusBadge({ status }) {
  const iconMap = {
    approved: <CheckCircle2 size={13} />,
    rejected: <XCircle size={13} />,
    needs_review: <AlertTriangle size={13} />,
    pending_review: <Clock size={13} />,
    uploaded: <Upload size={13} />,
  };

  return (
    <span className={`badge badge-${status || 'neutral'}`}>
      {iconMap[status] || null}
      <span>{humanizeStatus(status)}</span>
    </span>
  );
}

export function DuplicateBadge({ duplicateCheck }) {
  if (!duplicateCheck) return null;
  if (duplicateCheck.isDuplicate) {
    return (
      <span className="badge badge-rejected">
        <AlertTriangle size={12} />
        <span>Exact Duplicate</span>
      </span>
    );
  }
  if (duplicateCheck.hasPossibleDuplicates) {
    return (
      <span className="badge badge-warning">
        <AlertTriangle size={12} />
        <span>Possible Duplicate</span>
      </span>
    );
  }
  return null;
}

export default StatusBadge;
