import React, { useRef, useState } from 'react';
import { UploadCloud, FileText, Trash2 } from 'lucide-react';
import { formatBytes } from '../utils/formatters';

const ALLOWED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'];
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
]);
const MAX_SIZE_MB = Number(import.meta.env.VITE_MAX_FILE_SIZE_MB) || 10;

export default function FileDropzone({
  file,
  onFileSelect,
  onError,
  disabled = false,
}) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);

  const validateAndPick = (candidate) => {
    if (!candidate) return;
    const name = candidate.name || '';
    const ext = name.slice(name.lastIndexOf('.')).toLowerCase();

    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      onError?.(
        `Unsupported file type "${ext || 'unknown'}". Please upload a PDF, JPG, JPEG, or PNG invoice.`
      );
      return;
    }

    if (candidate.type && !ALLOWED_MIME_TYPES.has(candidate.type.toLowerCase())) {
      onError?.(
        `Invalid MIME type "${candidate.type}". Allowed formats: PDF, JPG, JPEG, PNG.`
      );
      return;
    }

    if (candidate.size > MAX_SIZE_MB * 1024 * 1024) {
      onError?.(
        `File exceeds maximum allowed size of ${MAX_SIZE_MB} MB (${formatBytes(candidate.size)}).`
      );
      return;
    }

    onError?.(null);
    onFileSelect(candidate);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = e.dataTransfer?.files?.[0];
    validateAndPick(dropped);
  };

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
        style={{ display: 'none' }}
        disabled={disabled}
        onChange={(e) => {
          validateAndPick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {!file ? (
        <div
          className={`dropzone ${dragging ? 'dragging' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => !disabled && inputRef.current?.click()}
          onKeyDown={(e) => {
            if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <div className="dropzone-icon">
            <UploadCloud size={28} />
          </div>
          <h3>Drag and drop your supplier invoice here</h3>
          <p>
            or click to browse · Supports <strong>PDF, JPG, JPEG, PNG</strong> up to{' '}
            <strong>{MAX_SIZE_MB} MB</strong>
          </p>
        </div>
      ) : (
        <div className="selected-file-box">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <div
              className="stat-icon blue"
              style={{ background: '#ffffff', border: '1px solid #bfdbfe' }}
            >
              <FileText size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 600,
                  color: '#0f1e36',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {file.name}
              </div>
              <div style={{ fontSize: 12, color: '#475569' }}>
                {formatBytes(file.size)} · {file.type || 'Invoice document'}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={disabled}
            onClick={() => onFileSelect(null)}
          >
            <Trash2 size={14} />
            <span>Remove</span>
          </button>
        </div>
      )}
    </div>
  );
}
