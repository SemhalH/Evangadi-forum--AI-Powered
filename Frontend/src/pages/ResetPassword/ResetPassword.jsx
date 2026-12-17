/**
 * ResetPassword: the page the link in the reset email opens
 * (`/reset-password?token=...`).
 *
 * The token is read once into state and removed from the address bar at once.
 * It is sent, with the new password, in the body of one POST on submit, and is
 * never logged. A wrong or used token is only found out on submit, so the form
 * is shown whenever the address carried a well-formed token.
 */
import { useEffect, useId, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import AuthFlowShell, { StatusMessage } from '../../components/AuthFlow/AuthFlowShell';
import authStyles from '../Auth/Auth.module.css';
import flow from '../../components/AuthFlow/AuthFlow.module.css';
import { useAuth } from '../../contexts/AuthContext';
import { authService } from '../../services/auth/auth.service';
import {
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_LENGTH,
  validateResetForm,
} from '../../services/auth/authPolicy';
import { hasTokenParam, readTokenFromSearch } from '../../services/auth/urlToken';

export default function ResetPassword() {
  const location = useLocation();
  const navigate = useNavigate();
  const { clearSession } = useAuth();
  const passwordId = useId();
  const confirmId = useId();

  const [token] = useState(() => readTokenFromSearch(location.search));
  const [hadTokenParam] = useState(() => hasTokenParam(location.search));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [problem, setProblem] = useState(null); // { field, message } from the form rules
  const [submitError, setSubmitError] = useState(null); // { kind, message } from the server
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (hadTokenParam) navigate({ pathname: location.pathname }, { replace: true });
  }, [hadTokenParam, location.pathname, navigate]);

  const handleSubmit = async event => {
    event.preventDefault();
    setSubmitError(null);

    const found = validateResetForm({ password, confirm });
    if (found) {
      setProblem(found);
      return;
    }
    setProblem(null);
    setSaving(true);
    try {
      await authService.resetPassword({ token, password });
      // The reset ended every session of this account; forget the one held here.
      clearSession();
      setPassword('');
      setConfirm('');
      setDone(true);
    } catch (error) {
      setSubmitError({ kind: error.kind, message: error.message });
    } finally {
      setSaving(false);
    }
  };

  const requestNew = (
    <Link to='/forgot-password' className={flow.footerLink}>
      Request a new reset link
    </Link>
  );

  if (done) {
    return (
      <AuthFlowShell
        status='ok'
        title='Password updated'
        subtitle='You can now sign in with your new password.'
      >
        <StatusMessage kind='success'>
          Your password has been changed. For your security you have been signed out everywhere.
        </StatusMessage>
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

  const linkDead = !token || submitError?.kind === 'invalidLink';
  if (linkDead) {
    return (
      <AuthFlowShell
        status='bad'
        title={token ? 'This link no longer works' : 'Reset link incomplete'}
        subtitle={
          token
            ? undefined
            : 'This address is missing the reset code from your email.'
        }
        footer={
          <Link to='/auth' className={flow.footerLink}>
            Back to sign in
          </Link>
        }
      >
        <StatusMessage kind='error'>
          {token
            ? submitError.message
            : 'Open the link in your email again, or ask for a new one.'}
        </StatusMessage>
        <div className={flow.actions}>
          <Link
            to='/forgot-password'
            className={`${authStyles.auth__button} ${authStyles['auth__button--primary']} ${flow.linkButton}`}
          >
            Request a new reset link
          </Link>
        </div>
      </AuthFlowShell>
    );
  }

  const fieldFor = name => (problem?.field === name ? problem.message : null);
  const toggleLabel = showPassword ? 'Hide passwords' : 'Show passwords';

  return (
    <AuthFlowShell
      title='Choose a new password'
      subtitle={`At least ${MIN_PASSWORD_LENGTH} characters (up to ${MAX_PASSWORD_BYTES} bytes).`}
      footer={requestNew}
    >
      <form className={authStyles.auth__form} onSubmit={handleSubmit} noValidate>
        <div className={authStyles.auth__inputGroup}>
          <label htmlFor={passwordId} className={authStyles.auth__label}>
            New Password
          </label>
          <div className={authStyles.auth__passwordWrap}>
            <input
              id={passwordId}
              type={showPassword ? 'text' : 'password'}
              autoComplete='new-password'
              placeholder='••••••••'
              className={`${authStyles.auth__input} ${authStyles.auth__inputPassword} ${flow.field} ${fieldFor('password') ? flow['field--invalid'] : ''}`}
              value={password}
              onChange={event => {
                setPassword(event.target.value);
                setProblem(null);
              }}
              aria-invalid={Boolean(fieldFor('password'))}
              aria-describedby={fieldFor('password') ? `${passwordId}-error` : undefined}
            />
            <button
              type='button'
              className={authStyles.auth__passwordToggle}
              onClick={() => setShowPassword(value => !value)}
              aria-label={toggleLabel}
              aria-pressed={showPassword}
            >
              {showPassword ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
            </button>
          </div>
          {fieldFor('password') && (
            <p id={`${passwordId}-error`} className={flow.fieldError}>
              {fieldFor('password')}
            </p>
          )}
        </div>

        <div className={authStyles.auth__inputGroup}>
          <label htmlFor={confirmId} className={authStyles.auth__label}>
            Confirm New Password
          </label>
          <input
            id={confirmId}
            type={showPassword ? 'text' : 'password'}
            autoComplete='new-password'
            placeholder='••••••••'
            className={`${authStyles.auth__input} ${flow.field} ${fieldFor('confirm') ? flow['field--invalid'] : ''}`}
            value={confirm}
            onChange={event => {
              setConfirm(event.target.value);
              setProblem(null);
            }}
            aria-invalid={Boolean(fieldFor('confirm'))}
            aria-describedby={fieldFor('confirm') ? `${confirmId}-error` : undefined}
          />
          {fieldFor('confirm') && (
            <p id={`${confirmId}-error`} className={flow.fieldError}>
              {fieldFor('confirm')}
            </p>
          )}
        </div>

        <StatusMessage kind='error'>{submitError?.message}</StatusMessage>

        <button
          type='submit'
          className={`${authStyles.auth__button} ${authStyles['auth__button--primary']}`}
          disabled={saving}
        >
          {saving ? 'Saving...' : 'Reset password'}
          {!saving && <ArrowRight size={16} className={authStyles.auth__buttonIcon} />}
        </button>
      </form>
    </AuthFlowShell>
  );
}
