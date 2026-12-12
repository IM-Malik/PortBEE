/** A certificate as Settings → HTTPS shows it. */
export type CertInfo = {
  names: string[];
  subject: string;
  issuer: string;
  selfSigned: boolean;
  /** ISO dates */
  from: string;
  until: string;
  /** Days left; negative once expired. */
  days: number;
  fingerprint: string;
  /** Certificates in the file: 1 is the server certificate alone, more means the CA's chain is included. */
  chain: number;
};

export type HttpsStatus = {
  /** PortBee serves HTTPS right now. */
  serving: boolean;
  port: number | null;
  /** The certificate in data/tls/, if any. */
  installed: CertInfo | null;
  /** Why the files in data/tls/ can't be used. */
  installedError: string | null;
  /** The installed certificate is the one being served. */
  inUse: boolean;
  /** A restart is needed to switch between HTTP and HTTPS. */
  restartNeeded: boolean;
  /** PORTBEE_TLS_CERT is set, so the files here are not the ones served. */
  managedElsewhere: boolean;
  /** A signing request waiting for the CA's certificate. */
  request: { csr: string; names: string[] } | null;
  suggested: string[];
  openssl: boolean;
  windows: boolean;
};
