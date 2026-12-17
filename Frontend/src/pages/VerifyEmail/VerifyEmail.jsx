/**
 * VerifyEmail: the page the link in the verification email opens
 * (`/verify-email?token=...`).
 *
 * The token is read once into state and removed from the address bar at once,
 * so it does not stay in the URL, the history entry or a screenshot. It is only
 * ever sent in the body of one POST and is never logged.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import AuthFlowShell, { StatusMessage } from '../../components/AuthFlow/AuthFlowShell';
import ResendVerification from '../../components/AuthFlow/ResendVerification';
import authStyles from '../Auth/Auth.module.css';
import flow from '../../components/AuthFlow/AuthFlow.module.css';
import { authService } from '../../services/auth/auth.service';
import { hasTokenParam, readTokenFromSearch } from '../../services/auth/urlToken';

// Failures where the same link may still work if tried again.
const RETRYABLE = new Set(['network', 'server', 'unavailable', 'rateLimited']);

export default function VerifyEmail() {
  const location = useLocation();
  const navigate = useNavigate();

  // Both are read once; the address bar is cleaned right after.
  const [token] = useState(() => readTokenFromSearch(location.search));
  const [hadTokenParam] = useState(() => hasTokenParam(location.search));
  const [result, setResult] = useState(() => ({ state: token ? 'verifying' : 'missing' }));
  const started = useRef(false);

  const attempt = useCallback(() => {
    authService
      .verifyEmail(token)
      .then(() => setResult({ state: 'success' }))
      .catch(error =>
        setResult({ state: 'failed', kind: error.kind, message: error.message }),
      );
  }, [token]);

  useEffect(() => {
    if (hadTokenParam) navigate({ pathname: location.pathname }, { replace: true });
  }, [hadTokenParam, location.pathname, navigate]);

  // React StrictMode runs effects twice in development. A token works once, so
  // the second run must not send it again.
  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    attempt();
  }, [token, attempt]);

  const retry = () => {
    setResult({ state: 'verifying' });
    attempt();
  };

  const signIn = (
    <Link to='/auth' className={flow.footerLink}>
      Back to sign in
    </Link>
  );

  if (result.state === 'verifying') {
    return (
      <AuthFlowShell status='busy' title='Verifying your email' subtitle='This only takes a moment.'>
        <StatusMessage kind='info'>Checking your link...</StatusMessage>
      </AuthFlowShell>
    );
  }

  if (result.state === 'success') {
    return (
      <AuthFlowShell
        status='ok'
        title='Email verified'
        subtitle='Thank you. Your account is ready to use.'
      >
        <StatusMessage kind='success'>Your email address has been verified.</StatusMessage>
        <div className={flow.actions}>
          <Link
            to='/auth'
            className={`${authStyles.auth__button} ${authStyles['auth__button--primary']} ${flow.linkButton}`}
          >
            Continue to sign in
          </Link>
        </div>
      </AuthFlowShell>
    );
  }

  const missing = result.state === 'missing';
  const canRetry = !missing && RETRYABLE.has(result.kind);

  return (
    <AuthFlowShell
      status='bad'
      title={missing ? 'Verification link incomplete' : 'We could not verify your email'}
      subtitle={
        missing
          ? 'This address is missing the verification code from your email.'
          : undefined
      }
      footer={signIn}
    >
      <StatusMessage kind='error'>
        {missing
          ? 'Open the link in your email again, or ask for a new one below.'
          : result.message}
      </StatusMessage>

      {!missing && !canRetry && (
        <p className={flow.hint}>
          If you have already verified your email, you can simply sign in. Otherwise ask for a
          new link below.
        </p>
      )}

      {canRetry && (
        <button
          type='button'
          className={`${authStyles.auth__button} ${authStyles['auth__button--primary']}`}
          onClick={retry}
        >
          Try again
        </button>
      )}

      <ResendVerification askForEmail title='Need a new link?' />
    </AuthFlowShell>
  );
}
