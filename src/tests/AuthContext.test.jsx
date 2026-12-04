import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AuthProvider, useAuth } from '../context/AuthContext';
import api from '../api/axios';

// No real server: /auth/me answers with whoever the stored token belongs to
vi.mock('../api/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const TOKEN_KEY = 'driveaway_token';
const USER_KEY = 'driveaway_user';
const alice = { _id: 'u1', name: 'Alice', email: 'alice@example.com', role: 'user' };
const bob = { _id: 'u2', name: 'Bob', email: 'bob@example.com', role: 'user' };

function WhoAmI() {
  const { user } = useAuth();
  return <p>{user ? `Signed in as ${user.name}` : 'Signed out'}</p>;
}

// What another tab does: change localStorage, then the browser fires 'storage' in this tab
const otherTabWrites = (key, value) => {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
};

describe('AuthContext cross-tab sync', () => {
  beforeEach(() => {
    localStorage.setItem(TOKEN_KEY, 'token-alice');
    localStorage.setItem(USER_KEY, JSON.stringify(alice));
    api.get.mockImplementation(async () => ({
      data: localStorage.getItem(TOKEN_KEY) === 'token-bob' ? bob : alice,
    }));
  });
  afterEach(() => {
    localStorage.clear();
    api.get.mockReset();
  });

  it('signs this tab out when another tab signs out', async () => {
    render(<AuthProvider><WhoAmI /></AuthProvider>);
    expect(await screen.findByText('Signed in as Alice')).toBeTruthy();

    act(() => {
      localStorage.removeItem(USER_KEY);
      otherTabWrites(TOKEN_KEY, null);
    });

    expect(await screen.findByText('Signed out')).toBeTruthy();
  });

  it('signs this tab out when another tab clears all storage', async () => {
    render(<AuthProvider><WhoAmI /></AuthProvider>);
    expect(await screen.findByText('Signed in as Alice')).toBeTruthy();

    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });

    expect(await screen.findByText('Signed out')).toBeTruthy();
  });

  it('switches to the new account when another tab signs in as someone else', async () => {
    render(<AuthProvider><WhoAmI /></AuthProvider>);
    expect(await screen.findByText('Signed in as Alice')).toBeTruthy();

    act(() => {
      localStorage.setItem(USER_KEY, JSON.stringify(bob));
      otherTabWrites(TOKEN_KEY, 'token-bob');
    });

    expect(await screen.findByText('Signed in as Bob')).toBeTruthy();
    expect(screen.queryByText('Signed in as Alice')).toBeNull();
  });

  it('ignores storage changes to unrelated keys', async () => {
    render(<AuthProvider><WhoAmI /></AuthProvider>);
    expect(await screen.findByText('Signed in as Alice')).toBeTruthy();
    const calls = api.get.mock.calls.length;

    act(() => otherTabWrites('driveaway_theme', 'dark'));

    expect(screen.getByText('Signed in as Alice')).toBeTruthy();
    expect(api.get.mock.calls.length).toBe(calls);
  });
});

function SignOutButton() {
  const { user, logout } = useAuth();
  return (
    <>
      <p>{user ? `Signed in as ${user.name}` : 'Signed out'}</p>
      <button type="button" onClick={logout}>Sign out</button>
    </>
  );
}

describe('AuthContext sign-out', () => {
  beforeEach(() => {
    localStorage.setItem(TOKEN_KEY, 'token-alice');
    localStorage.setItem(USER_KEY, JSON.stringify(alice));
    api.get.mockResolvedValue({ data: alice });
  });
  afterEach(() => {
    localStorage.clear();
    api.get.mockReset();
    api.post.mockReset();
  });

  it('tells the server to end the session, sending the token being signed out', async () => {
    api.post.mockResolvedValue({ data: { message: 'Signed out' } });
    render(<AuthProvider><SignOutButton /></AuthProvider>);
    expect(await screen.findByText('Signed in as Alice')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(screen.getByText('Signed out')).toBeTruthy();
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(api.post).toHaveBeenCalledWith('/auth/logout', undefined, expect.objectContaining({
      headers: { Authorization: 'Bearer token-alice' },
    }));
  });

  it('still signs out here when the server cannot be reached', async () => {
    api.post.mockRejectedValue(new Error('Network Error'));
    render(<AuthProvider><SignOutButton /></AuthProvider>);
    expect(await screen.findByText('Signed in as Alice')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(screen.getByText('Signed out')).toBeTruthy();
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });
});
