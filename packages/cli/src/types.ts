export type OutputOptions = {
  json?: boolean;
};

export type RepoRef = {
  workspace: string;
  repo: string;
};

export type BasicCredentials = {
  type?: 'basic';
  username: string;
  appPassword: string;
  storage?: 'env' | 'keychain' | 'plaintext';
};

export type OAuthCredentials = {
  type: 'oauth';
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  clientId: string;
  clientSecret: string;
  scopes?: string[];
};

export type Credentials = BasicCredentials | OAuthCredentials;

export type StoredAuth = {
  type: 'basic';
  username: string;
  storage: 'keychain' | 'plaintext';
  token?: string;
};

export type StoredConfig = {
  credentials?: Credentials;
  auth?: StoredAuth;
  defaultRepo?: string;
};
