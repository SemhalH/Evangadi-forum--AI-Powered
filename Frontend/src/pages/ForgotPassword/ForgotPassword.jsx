/**
 * ForgotPassword: asks for an email address and has the server send a reset
 * link. The server answers the same way whether or not the address has an
 * account, and this page repeats that answer, so nobody can use it to find out
 * who is registered.
 */
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import AuthFlowShell, { StatusMessage } from '../../components/AuthFlow/AuthFlowShell';
import authStyles from '../Auth/Auth.module.css';
import flow from '../../components/AuthFlow/AuthFlow.module.css';
import { authService } from '../../services/auth/auth.service';
import { normalizeEmailInput, validateEmail } from '../../services/auth/authPolicy';

export default function ForgotPassword() {
  const inputId = useId();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState(null);
  const [submitError, setSubmitError] = useState(null);
  const [sentMessage, setSentMessage] = useState(null);
  const [sending, setSending] = useState(false);

  const handleSubmit = async event => {
    event.preventDefault();
    setSubmitError(null);

    const problem = validateEmail(email);
    if (problem) {
      setFieldError(problem);
      return;
    }
    setFieldError(null);
    setSending(true);
    try {
      const { message } = await authService.forgotPassword(normalizeEmailInput(email));
      setSentMessage(
        message ||
          'If that address belongs to an account, we have sent a link to reset the password.',
      );
    } catch (error) {
      setSubmitError(error.message);
    } finally {
      setSending(false);
    }
  };

  const backToSignIn = (
    <Link to='/auth' className={flow.footerLink}>
      Back to sign in
    </Link>
  );

  if (sentMessage) {
    return (
      <AuthFlowShell
        status='ok'
        title='Check your email'
        subtitle='Follow the link in the message to choose a new password.'
        footer={backToSignIn}
      >
        <StatusMessage kind='success'>{sentMessage}</StatusMessage>
        <p className={flow.hint}>
          The link works for a short time and only once. If nothing arrives in a few minutes,
          check your spam folder, or{' '}
          <button
            type='button'
            className={authStyles.auth__formFooterLink}
            onClick={() => setSentMessage(null)}
          >
            try again
          </button>
          .
        </p>
      </AuthFlowShell>
    );
  }

  return (
    <AuthFlowShell
      title='Forgot your password?'
      subtitle="Enter your email address and we'll send you a link to reset it."
    >
      <form className={authStyles.auth__form} onSubmit={handleSubmit} noValidate>
        <div className={authStyles.auth__inputGroup}>
          <label htmlFor={inputId} className={authStyles.auth__label}>
            Email Address
          </label>
          <input
            id={inputId}
            type='email'
            autoComplete='email'
            placeholder='Enter your email address'
            className={`${authStyles.auth__input} ${flow.field} ${fieldError ? flow['field--invalid'] : ''}`}
            value={email}
            onChange={event => {
              setEmail(event.target.value);
              setFieldError(null);
            }}
            aria-invalid={Boolean(fieldError)}
            aria-describedby={fieldError ? `${inputId}-error` : undefined}
          />
          {fieldError && (
            <p id={`${inputId}-error`} className={flow.fieldError}>
              {fieldError}
            </p>
          )}
        </div>

        <StatusMessage kind='error'>{submitError}</StatusMessage>

        <button
          type='submit'
          className={`${authStyles.auth__button} ${authStyles['auth__button--primary']}`}
          disabled={sending}
        >
          {sending ? 'Sending...' : 'Send reset link'}
          {!sending && <ArrowRight size={16} className={authStyles.auth__buttonIcon} />}
        </button>
      </form>

      {/* Both go to the combined /auth page; "Sign up" opens its register form. */}
      <div className={flow.altLinks}>
        <p className={flow.altLinksText}>
          Already have an account?{' '}
          <Link to='/auth' className={flow.footerLink}>
            Log in
          </Link>
        </p>
        <p className={flow.altLinksText}>
          Don&apos;t have an account?{' '}
          <Link to='/auth' state={{ mode: 'register' }} className={flow.footerLink}>
            Sign up
          </Link>
        </p>
      </div>
    </AuthFlowShell>
  );
}
