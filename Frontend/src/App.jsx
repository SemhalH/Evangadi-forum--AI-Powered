/**
 * Route map: public pages live outside `Layout`; forum tools use `ProtectedRoute`.
 * Add new `<Route>` entries here, then wire navigation in `Sidebar.jsx` and
 * `Layout.jsx` (`getTitle` / `getSubtitle`) so the shell stays in sync.
 */
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider } from "./contexts/AuthContext";
import Layout from "./components/Layout/Layout";
import ProtectedRoute from "./components/ProtectedRoute/ProtectedRoute";
import RoleProtectedRoute from "./components/ProtectedRoute/RoleProtectedRoute";
import { lazy, Suspense } from "react";
import SiteTranslator from "./components/SiteTranslator/SiteTranslator.jsx";

const LazyAdmin = lazy(() => import("./pages/Admin/Admin"));
const LazyRagDocuments = lazy(
  () => import("./pages/RagDocuments/RagDocuments"),
);
const LazyMyQuestions = lazy(() => import("./pages/MyQuestions/MyQuestions"));
const LazyPostQuestion = lazy(
  () => import("./pages/PostQuestion/PostQuestion"),
);
const LazyQuestionDetails = lazy(
  () => import("./pages/QuestionDetails/QuestionDetails"),
);
const LazyDashboard = lazy(() => import("./pages/Dashboard/Dashboard"));
const Auth = lazy(() => import("./pages/Auth/Auth"));
const Landing = lazy(() => import("./pages/Landing/Landing"));
const VerifyEmail = lazy(() => import("./pages/VerifyEmail/VerifyEmail"));
const ForgotPassword = lazy(
  () => import("./pages/ForgotPassword/ForgotPassword"),
);
const ResetPassword = lazy(() => import("./pages/ResetPassword/ResetPassword"));
const Profile = lazy(() => import("./pages/Profile/Profile"));

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <SiteTranslator />
        <Suspense
          fallback={
            <div role="status" aria-live="polite">
              Loading page…
            </div>
          }
        >
          <Routes>
            {/* Public routes */}
            <Route path="/" element={<Landing />} />
            <Route path="/auth" element={<Auth />} />
            {/* The emailed links open /verify-email and /reset-password: keep
              these paths in step with backend/src/utils/mail/mailer.js. */}
            <Route path="/verify-email" element={<VerifyEmail />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />

            {/* Protected routes with Layout */}
            <Route element={<Layout />}>
              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute>
                    <Suspense fallback={<div>Loading...</div>}>
                      <LazyDashboard />
                    </Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/questions/ask"
                element={
                  <ProtectedRoute>
                    <Suspense fallback={<div>Loading...</div>}>
                      <LazyPostQuestion />
                    </Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/my-questions"
                element={
                  <ProtectedRoute>
                    <Suspense fallback={<div>Loading...</div>}>
                      <LazyMyQuestions />
                    </Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/question/:questionHash"
                element={
                  <ProtectedRoute>
                    <Suspense fallback={<div>Loading...</div>}>
                      <LazyQuestionDetails />
                    </Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/rag-documents"
                element={
                  <ProtectedRoute>
                    <Suspense fallback={<div>Loading...</div>}>
                      <LazyRagDocuments />
                    </Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin"
                element={
                  <RoleProtectedRoute allowedRoles={["admin", "moderator"]}>
                    <Suspense fallback={<div>Loading...</div>}>
                      <LazyAdmin />
                    </Suspense>
                  </RoleProtectedRoute>
                }
              />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute>
                    <Profile />
                  </ProtectedRoute>
                }
              />
              {/* The assistant is the floating widget on every page. This keeps
                old /chat links and bookmarks working. */}
              <Route
                path="/chat"
                element={<Navigate to="/dashboard" replace />}
              />
            </Route>

            {/* Catch-all redirect */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
