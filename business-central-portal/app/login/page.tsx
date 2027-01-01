"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { Icon } from "@/components/icons";
import { BrandIcon } from "@/components/brand-icon";
import { Button } from "@/components/ui";
import type { User } from "@/lib/types";
import { api, post } from "@/lib/api";
import { deviceTimezone } from "@/lib/date-time";
import { usingFullyOfflineNativeDatabase } from "@/lib/native-database";
import type { Session } from "@/lib/types";

function dashboardFor(user: User) {
  const isMerchant = user.roles.some((role) => {
    const code = role.code.toUpperCase();
    return code === "OWNER" || code === "MERCHANT";
  });
  // Owners and managers are not tied to one shop, so they choose one first.
  return isMerchant || !user.shop_id ? "/select-shop" : "/staff/dashboard";
}

export default function LoginPage() {
  const { login, user, ready } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [merchantId, setMerchantId] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const suppressPasswordClickUntilRef = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState(false);
  const [setupReady, setSetupReady] = useState(() => !usingFullyOfflineNativeDatabase());
  const [merchantName, setMerchantName] = useState("");
  const [shopName, setShopName] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [restoring, setRestoring] = useState(false);
  const [backupPassword, setBackupPassword] = useState("");

  useEffect(() => {
    if (!usingFullyOfflineNativeDatabase()) return;
    api<{ configured: boolean }>("/local/setup-status")
      .then((status) => {
        setSetup(!status.configured);
        setSetupReady(true);
      })
      .catch((reason) =>
        setError(reason instanceof Error ? reason.message : "Local setup is unavailable."),
      );
  }, []);

  useEffect(() => {
    if (ready && user) router.replace(dashboardFor(user));
  }, [ready, user, router]);

  function togglePasswordVisibility() {
    const input = passwordInputRef.current;
    const selectionStart = input?.selectionStart ?? password.length;
    const selectionEnd = input?.selectionEnd ?? selectionStart;
    setShowPassword((value) => !value);
    window.requestAnimationFrame(() => {
      const nextInput = passwordInputRef.current;
      nextInput?.focus({ preventScroll: true });
      nextInput?.setSelectionRange(selectionStart, selectionEnd);
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (setup) {
        const next = restoring
          ? await post<Session | { status: "dismissed" }>("/local/restore", {
              backup_password: backupPassword,
              email: email.trim(),
              password,
            })
          : await post<Session>("/local/setup", {
              merchant_name: merchantName,
              shop_name: shopName,
              currency_code: currency,
              device_timezone: deviceTimezone(),
              email: email.trim(),
              password,
            });
        if (!("user" in next)) {
          setError("No backup file was chosen.");
          return;
        }
        localStorage.setItem("bc.session", JSON.stringify(next));
        window.dispatchEvent(new CustomEvent("bc-session", { detail: next }));
        router.replace(dashboardFor(next.user));
        return;
      }
      const account = await login(email.trim(), password, merchantId.trim());
      router.replace(dashboardFor(account));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to sign in.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-story">
        <div className="brand brand-light">
          <span className="brand-mark">
            <BrandIcon />
          </span>
          <span>
            Business Central<small>Merchant workspace</small>
          </span>
        </div>
        <div className="story-copy">
          <span className="story-pill">
            <i />
            One clear view of your day
          </span>
          <h1>
            Run the shop.
            <br />
            <em>We’ll organize the rest.</em>
          </h1>
          <p>
            Sales, stock, repairs and your team—simple enough for the counter, complete enough for
            the owner.
          </p>
        </div>
        <div className="mini-dashboard">
          <div className="mini-top">
            <span>Your day, organized</span>
            <small>Live</small>
          </div>
          <div className="login-feature">
            <Icon name="cart" />
            <span>Sell at the counter</span>
          </div>
          <div className="login-feature">
            <Icon name="package" />
            <span>Know what is in stock</span>
          </div>
          <div className="login-feature">
            <Icon name="chart" />
            <span>See today’s result</span>
          </div>
        </div>
        <p className="story-foot">Built for busy local businesses</p>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <div className="mobile-login-brand">
            <span className="brand-mark">
              <BrandIcon />
            </span>
            Business Central
          </div>
          <p className="eyebrow">{setup ? "Welcome" : "Welcome back"}</p>
          <h2>
            {!setup
              ? "Sign in to your workspace"
              : restoring
                ? "Restore from a backup"
                : "Set up your workspace"}
          </h2>
          <p className="login-intro">
            {!setup
              ? "Use your merchant or staff account to continue."
              : restoring
                ? "Choose the backup file of your business and a new sign-in for the owner. Staff need a new password from you afterwards."
                : "Your business data stays on this device."}
          </p>
          <form className="login-form" onSubmit={submit}>
            {setup && restoring && (
              <label className="field">
                <span>Backup password</span>
                <input
                  type="password"
                  required
                  autoComplete="off"
                  value={backupPassword}
                  onChange={(event) => setBackupPassword(event.target.value)}
                />
                <small>The password that was chosen when the backup was made.</small>
              </label>
            )}
            {setup && !restoring && (
              <>
                <label className="field">
                  <span>Business name</span>
                  <input
                    required
                    value={merchantName}
                    onChange={(event) => setMerchantName(event.target.value)}
                  />
                </label>
                <label className="field">
                  <span>Shop name</span>
                  <input
                    required
                    value={shopName}
                    onChange={(event) => setShopName(event.target.value)}
                  />
                </label>
                <label className="field">
                  <span>Currency</span>
                  <select value={currency} onChange={(event) => setCurrency(event.target.value)}>
                    {["USD", "MMK", "THB"].map((code) => (
                      <option key={code}>{code}</option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label className="field">
              <span>{restoring ? "New owner email address" : "Email address"}</span>
              <input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="email@yourshop.com"
                required
                autoFocus
              />
            </label>
            <div className="field">
              <label htmlFor="login-password">{restoring ? "New password" : "Password"}</label>
              <div className="password-field">
                <input
                  key={showPassword ? "visible-password" : "hidden-password"}
                  id="login-password"
                  ref={passwordInputRef}
                  type={showPassword ? "text" : "password"}
                  autoComplete={setup ? "new-password" : "current-password"}
                  minLength={setup ? 8 : undefined}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  required
                />
                <button
                  className="password-toggle"
                  type="button"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  onTouchEnd={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    suppressPasswordClickUntilRef.current = Date.now() + 750;
                    togglePasswordVisibility();
                  }}
                  onClick={(event) => {
                    if (Date.now() < suppressPasswordClickUntilRef.current) {
                      event.preventDefault();
                      return;
                    }
                    togglePasswordVisibility();
                  }}
                >
                  <Icon name={showPassword ? "eye-off" : "eye"} size={18} />
                </button>
              </div>
            </div>
            {!setup && (
              <details className="merchant-id">
                <summary>Sign in to a specific merchant</summary>
                <label className="field">
                  <span>Merchant ID</span>
                  <input
                    value={merchantId}
                    onChange={(event) => setMerchantId(event.target.value)}
                    placeholder="Only needed for multi-merchant accounts"
                  />
                </label>
              </details>
            )}
            {error && (
              <div className="form-error" role="alert">
                <Icon name="close" size={16} />
                {error}
              </div>
            )}
            <button type="submit" className="login-submit" disabled={loading || !setupReady}>
              {loading ? (
                <>
                  <span className="spinner" />
                  {!setup ? "Signing in…" : restoring ? "Restoring…" : "Creating…"}
                </>
              ) : (
                <>
                  {!setup ? "Sign in" : restoring ? "Choose backup file" : "Create workspace"}{" "}
                  <Icon name="arrow" size={18} />
                </>
              )}
            </button>
          </form>
          {setup ? (
            <Button
              type="button"
              variant="ghost"
              disabled={loading}
              onClick={() => {
                setError("");
                setRestoring(!restoring);
              }}
            >
              {restoring ? "Start a new workspace instead" : "Restore from a backup"}
            </Button>
          ) : (
            <p className="login-help">Having trouble? Contact your merchant owner.</p>
          )}
        </div>
      </section>
    </main>
  );
}
