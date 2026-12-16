"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { rvbAuthService, isTerminalRvbAuthError, type RvbSafeUser } from "../services/rvb-auth.service";

type RvbAuthState = {
  user: RvbSafeUser | null;
  loading: boolean;
  isAuthenticated: boolean;
  login: (tag: string, password: string) => Promise<RvbSafeUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  changePassword: (payload: { currentPassword: string; newPassword: string; confirmPassword: string }) => Promise<void>;
  completeOnboarding: (profilePicture: string) => Promise<RvbSafeUser>;
  setUser: (u: RvbSafeUser | null) => void;
};

type RvbBootstrapOutcome =
  | { ok: true; account: RvbSafeUser }
  | { ok: false; error: unknown };

const Ctx = createContext<RvbAuthState | null>(null);

export function RvbAuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<RvbSafeUser | null>(null);
  const [loading, setLoading] = useState(true);
  const pathname = usePathname();
  const authRequestEpochRef = useRef(0);
  // The explicit RVB-surface cookie probe is shared while in flight. Once a
  // session has been confirmed or rejected, pathname changes must not repeat
  // a terminal refresh request.
  const rvbBootstrapResolvedRef = useRef(false);
  const rvbBootstrapPromiseRef = useRef<Promise<RvbBootstrapOutcome> | null>(null);

  // User-driven auth updates invalidate any older bootstrap/me request so a
  // late response cannot overwrite a successful login, logout or profile edit.
  const setUser = useCallback((nextUser: RvbSafeUser | null) => {
    authRequestEpochRef.current += 1;
    rvbBootstrapResolvedRef.current = true;
    rvbBootstrapPromiseRef.current = null;
    setUserState(nextUser);
    setLoading(false);
  }, []);

  const loadMe = useCallback(async () => {
    const requestEpoch = ++authRequestEpochRef.current;
    const isCurrentRequest = () => authRequestEpochRef.current === requestEpoch;
    const onRvbSurface = pathname === "/rvb" || pathname.startsWith("/rvb/");
    // Access token is memory-only: on full refresh it is null — restore via HttpOnly refresh cookie
    const token = rvbAuthService.getAccessToken();
    if (token) {
      try {
        const me = await rvbAuthService.me();
        if (!isCurrentRequest()) return;
        if (onRvbSurface) rvbBootstrapResolvedRef.current = true;
        setUserState(me);
        setLoading(false);
        return;
      } catch (error) {
        if (!isCurrentRequest()) return;
        if (isTerminalRvbAuthError(error)) {
          rvbBootstrapResolvedRef.current = true;
          rvbAuthService.clearLocal();
          setUserState(null);
          setLoading(false);
          return;
        }
        if (onRvbSurface) rvbBootstrapResolvedRef.current = false;
        // access expired, fall through to refresh
      }
    }
    // No token or me failed → attempt silent refresh using HttpOnly cookie.
    // PBS-BUG-029: on the RVB surface allow an explicit cookie probe even when
    // the local hint is absent (hint is an optimization, not proof of absence).
    // Share the in-flight bootstrap so Strict Mode's second effect invocation
    // waits for the same result instead of exposing a logged-out state early.
    if (onRvbSurface) {
      if (rvbBootstrapResolvedRef.current && !rvbBootstrapPromiseRef.current) {
        setLoading(false);
        return;
      }

      let bootstrapPromise = rvbBootstrapPromiseRef.current;
      if (!bootstrapPromise) {
        bootstrapPromise = rvbAuthService.restoreSessionFromCookie().then(
          (refreshed) => ({ ok: true as const, account: refreshed.account }),
          (error) => ({ ok: false as const, error }),
        );
        rvbBootstrapPromiseRef.current = bootstrapPromise;
      }

      const outcome = await bootstrapPromise;
      if (!isCurrentRequest()) return;
      if (rvbBootstrapPromiseRef.current === bootstrapPromise) {
        rvbBootstrapPromiseRef.current = null;
      }

      if (outcome.ok) {
        rvbBootstrapResolvedRef.current = true;
        setUserState(outcome.account);
      } else if (isTerminalRvbAuthError(outcome.error)) {
        rvbBootstrapResolvedRef.current = true;
        rvbAuthService.clearLocal();
        setUserState(null);
      } else {
        // Transient failures remain retryable on a later RVB navigation/reload.
        rvbBootstrapResolvedRef.current = false;
      }
      setLoading(false);
      return;
    }

    // Ordinary HSH routes keep the gated refresh() so unauthenticated pages
    // stay quiet with zero refresh traffic.
    try {
      const refreshed = await rvbAuthService.refresh();
      if (!isCurrentRequest()) return;
      setUserState(refreshed.account);
    } catch (e) {
      if (!isCurrentRequest()) return;
      // PBS-BUG-030: destroy local session state ONLY on positive server
      // evidence the session is terminal (see isTerminalRvbAuthError).
      // Transient bootstrap failures (network/5xx) preserve the hint, the
      // HttpOnly cookie, and any already-known user so a later retry/reload
      // can recover. Cold bootstrap simply stays user === null.
      if (isTerminalRvbAuthError(e)) {
        rvbAuthService.clearLocal();
        setUserState(null);
      } else if (onRvbSurface) {
        // A transient failure is retryable on a later RVB navigation/reload.
        rvbBootstrapResolvedRef.current = false;
      }
    } finally {
      if (isCurrentRequest()) setLoading(false);
    }
  }, [pathname]);

  useEffect(() => { void loadMe(); }, [loadMe]);

  // After user is set, sync presentation language from account (authoritative)
  useEffect(() => {
    if (user) {
      (async () => {
        try {
          const { rvbUiPreferencesService } = await import("../services/rvb-ui-preferences.service");
          await rvbUiPreferencesService.syncFromAccount();
        } catch {}
      })();
    }
  }, [user?.id]);

  useEffect(() => {
    // PBS-BUG-030: authFetch notifies ONLY after a terminal refresh failure
    // (classification happens before notifyAuthFailure), so an unconditional
    // clear here remains correct. Transient refresh failures never notify.
    const unsub = rvbAuthService.subscribeAuthFailure(() => {
      authRequestEpochRef.current += 1;
      rvbBootstrapResolvedRef.current = true;
      rvbBootstrapPromiseRef.current = null;
      rvbAuthService.clearLocal();
      setUserState(null);
      setLoading(false);
    });
    return unsub;
  }, []);

  const login = useCallback(async (tag: string, password: string) => {
    const res = await rvbAuthService.login(tag, password);
    authRequestEpochRef.current += 1;
    rvbBootstrapResolvedRef.current = true;
    rvbBootstrapPromiseRef.current = null;
    setUserState(res.account);
    setLoading(false);
    try {
      const { rvbUiPreferencesService } = await import("../services/rvb-ui-preferences.service");
      await rvbUiPreferencesService.syncFromAccount();
    } catch {}
    return res.account;
  }, []);

  const logout = useCallback(async () => {
    authRequestEpochRef.current += 1;
    rvbBootstrapResolvedRef.current = true;
    rvbBootstrapPromiseRef.current = null;
    await rvbAuthService.logout();
    setUserState(null);
    setLoading(false);
  }, []);

  const refresh = useCallback(async () => {
    const data = await rvbAuthService.refresh();
    authRequestEpochRef.current += 1;
    rvbBootstrapResolvedRef.current = true;
    rvbBootstrapPromiseRef.current = null;
    setUserState(data.account);
    setLoading(false);
  }, []);

  const changePassword = useCallback(async (payload: { currentPassword: string; newPassword: string; confirmPassword: string }) => {
    const data = await rvbAuthService.changePassword(payload);
    authRequestEpochRef.current += 1;
    rvbBootstrapResolvedRef.current = true;
    rvbBootstrapPromiseRef.current = null;
    if (data.account) setUserState(data.account);
    setLoading(false);
  }, []);

  const completeOnboarding = useCallback(async (profilePicture: string) => {
    const account = await rvbAuthService.onboarding(profilePicture);
    authRequestEpochRef.current += 1;
    rvbBootstrapResolvedRef.current = true;
    rvbBootstrapPromiseRef.current = null;
    setUserState(account as RvbSafeUser);
    setLoading(false);
    return account as RvbSafeUser;
  }, []);

  const value = useMemo<RvbAuthState>(() => ({
    user,
    loading,
    isAuthenticated: !!user,
    login,
    logout,
    refresh,
    changePassword,
    completeOnboarding,
    setUser,
  }), [user, loading, login, logout, refresh, changePassword, completeOnboarding, setUser]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useRvbAuth(): RvbAuthState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useRvbAuth must be used within RvbAuthProvider");
  return ctx;
}
