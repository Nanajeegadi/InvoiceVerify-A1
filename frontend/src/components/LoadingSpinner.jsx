import React from 'react';
import { Loader2 } from 'lucide-react';

export default function LoadingSpinner({ label = 'Loading data...' }) {
  return (
    <div className="loading-box" role="status" aria-live="polite">
      <Loader2 size={28} className="spin" color="#2563eb" />
      <span>{label}</span>
    </div>
  );
}
