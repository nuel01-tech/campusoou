import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session as AuthSession, User } from '@supabase/supabase-js';
import { getAuthSession, getMyProfile, isStudentUser, onAuthChange, signOut, type Role } from '@/services/auth';
import type { Profile } from '@/types';

interface AuthState {
  ready: boolean;
  user: User | null;
  profile: Profile | null;
  role: Role | null;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  ready: false,
  user: null,
  profile: null,
  role: null,
  refreshAuth: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [studentAccount, setStudentAccount] = useState(false);
  const [ready, setReady] = useState(false);
  const lastUserIdRef = useRef<string | null>(null);

  const syncSession = useCallback(async (s: AuthSession | null) => {
    const user = s?.user ?? null;
    if (!user) {
      lastUserIdRef.current = null;
      setSession(null);
      setProfile(null);
      setStudentAccount(false);
      setReady(true);
      return;
    }

    const sameUser = lastUserIdRef.current === user.id;

    if (user.is_anonymous) {
      try {
        const claimed = await isStudentUser(user.id);
        lastUserIdRef.current = user.id;
        setSession(s);
        setProfile(null);
        setStudentAccount(claimed);
      } catch {
        // Transient network hiccup during token refresh: preserve current student
        // role for the same user instead of kicking them off /me mid-check-in.
        setSession(s);
        if (!sameUser) {
          setProfile(null);
          setStudentAccount(false);
        }
      } finally {
        setReady(true);
      }
      return;
    }

    try {
      const p = await getMyProfile(user.id);
      if (p && !p.active) {
        await signOut().catch(() => {});
        lastUserIdRef.current = null;
        setSession(null);
        setProfile(null);
        setStudentAccount(false);
      } else {
        const isStu = !p ? await isStudentUser(user.id) : false;
        lastUserIdRef.current = user.id;
        setSession(s);
        setProfile(p);
        setStudentAccount(isStu);
      }
    } catch {
      setSession(s);
      if (!sameUser) {
        setProfile(null);
        setStudentAccount(false);
      }
    } finally {
      setReady(true);
    }
  }, []);

  const refreshAuth = useCallback(async () => {
    const s = await getAuthSession().catch(() => null);
    await syncSession(s);
  }, [syncSession]);

  useEffect(() => {
    let active = true;
    getAuthSession()
      .then((s) => {
        if (active) void syncSession(s);
      })
      .catch(() => {
        if (active) setReady(true);
      });

    const unsubscribe = onAuthChange((s) => {
      if (active) void syncSession(s);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [syncSession]);

  const value = useMemo<AuthState>(() => {
    const user = session?.user ?? null;
    const role: Role | null = !user ? null : studentAccount ? 'student' : (profile?.role ?? null);
    return { ready, user, profile, role, refreshAuth };
  }, [ready, session, profile, studentAccount, refreshAuth]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
