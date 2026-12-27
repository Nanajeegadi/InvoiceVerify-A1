import { useCallback, useEffect, useState } from 'react';
import {
  fetchAllInvoicesForStats,
  getApiErrorMessage,
  listInvoices,
} from '../services/api';

/**
 * Reusable hook to fetch paginated/filtered invoice lists from GET /api/invoices.
 */
export function useInvoices(params = {}, { fetchAll = false } = {}) {
  const [invoices, setInvoices] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const paramsKey = JSON.stringify(params);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (fetchAll) {
        const res = await fetchAllInvoicesForStats();
        setInvoices(res.items);
        setPagination({
          page: 1,
          limit: res.total || 20,
          total: res.total,
          totalPages: 1,
        });
      } else {
        const parsed = JSON.parse(paramsKey);
        const res = await listInvoices(parsed);
        setInvoices(res.data || []);
        setPagination(
          res.pagination || { page: 1, limit: 20, total: 0, totalPages: 1 }
        );
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load invoices.'));
    } finally {
      setLoading(false);
    }
  }, [paramsKey, fetchAll]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { invoices, pagination, loading, error, refresh };
}
