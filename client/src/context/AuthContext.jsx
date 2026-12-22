import { createContext, useContext } from 'react';

/** Sign-in state for the shell. Default: no sign-in configured (local use, and tests that render the app directly). */
export const AuthContext = createContext({ required: false, signOut: async () => {} });
export const useAuth = () => useContext(AuthContext);
