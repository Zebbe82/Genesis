"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { PhotoKeyworderLogin, type PhotoKeyworderAccountStatus } from "@/components/photokeyworder-login";
import { SiteHeader } from "@/components/site-header";

const AccountPanelContext = createContext<() => void>(() => {});
export function useOpenPhotoKeyworderAccount() {
  return useContext(AccountPanelContext);
}

export function AppFrame({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<PhotoKeyworderAccountStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [developerEdition, setDeveloperEdition] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const requestVersion = useRef(0);

  const loadAccount = useCallback(async (refreshBalance = false) => {
    const request = ++requestVersion.current;
    try {
      const response = await fetch(`/api/photokeyworder/session${refreshBalance ? "?balance=1" : ""}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Cannot check account status.");
      const status = await response.json() as PhotoKeyworderAccountStatus & { developerEdition: boolean };
      if (request !== requestVersion.current) return null;
      setAccount(status);
      setDeveloperEdition(status.developerEdition === true);
      return status;
    } finally {
      if (request === requestVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccount().then((status) => {
      if (status?.state === "connected") return loadAccount(true);
    }).catch(() => null);
    return () => {
      requestVersion.current += 1;
    };
  }, [loadAccount]);

  if (loading) {
    return (
      <div className="flex min-h-full flex-1 items-center justify-center bg-background px-4">
        <p className="text-sm text-neutral-300">Checking the PhotoKeyworder account…</p>
      </div>
    );
  }

  const connected = account?.state === "connected";
  async function accountChanged(refreshBalance = false, signedIn = false) {
    const updated = await loadAccount(refreshBalance);
    if (signedIn && updated?.state === "connected") setShowLogin(false);
  }
  const showStandaloneLogin = !connected && !developerEdition;
  if (showStandaloneLogin) {
    return (
      <PhotoKeyworderLogin account={account} onChange={accountChanged} />
    );
  }

  function openAccount() {
    setShowLogin(true);
    window.scrollTo({ top: 0 });
    void loadAccount(true).catch(() => null);
  }
  return (
    <AccountPanelContext.Provider value={openAccount}>
      <SiteHeader
        developerEdition={developerEdition}
        accountActive={connected}
        onAccountClick={openAccount}
      />
      {showLogin && (
        <PhotoKeyworderLogin
          account={account}
          onChange={accountChanged}
          onClose={() => setShowLogin(false)}
        />
      )}
      <main className="flex-1">{children}</main>
    </AccountPanelContext.Provider>
  );
}
