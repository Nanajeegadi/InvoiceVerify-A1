import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './hooks/useToast';
import ToastContainer from './components/ToastContainer';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import UploadInvoice from './pages/UploadInvoice';
import InvoiceReview from './pages/InvoiceReview';
import InvoiceHistory from './pages/InvoiceHistory';
import Verification from './pages/Verification';
import ApprovalManagement from './pages/ApprovalManagement';

export default function App() {
  return (
    <ToastProvider>
      <BrowserRouter>
        <Layout>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/upload" element={<UploadInvoice />} />
            <Route path="/review" element={<InvoiceReview />} />
            <Route path="/review/:id" element={<InvoiceReview />} />
            <Route path="/history" element={<InvoiceHistory />} />
            <Route path="/verification" element={<Verification />} />
            <Route path="/verification/:id" element={<Verification />} />
            <Route path="/approvals" element={<ApprovalManagement />} />
            <Route path="/approvals/:id" element={<ApprovalManagement />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Layout>
        <ToastContainer />
      </BrowserRouter>
    </ToastProvider>
  );
}
