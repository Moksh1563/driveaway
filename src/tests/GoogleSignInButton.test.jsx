import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import GoogleSignInButton from '../components/account/GoogleSignInButton';
import api from '../api/axios';

// No real server and no Google script: the API client and window.google are test doubles
vi.mock('../api/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const fakeGoogle = () => {
  const id = { initialize: vi.fn(), renderButton: vi.fn() };
  window.google = { accounts: { id } };
  return id;
};

describe('GoogleSignInButton', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
  });
  afterEach(() => {
    delete window.google;
  });

  it('shows nothing when the server has Google sign-in turned off', async () => {
    api.get.mockResolvedValue({ data: { enabled: false, clientId: null } });
    const { container } = render(<GoogleSignInButton onSignedIn={vi.fn()} />);

    await waitFor(() => expect(container.innerHTML).toBe(''));
    expect(api.get).toHaveBeenCalledWith('/auth/google/config');
  });

  it('shows nothing when the config cannot be loaded', async () => {
    api.get.mockRejectedValue(new Error('offline'));
    const { container } = render(<GoogleSignInButton onSignedIn={vi.fn()} />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it("renders Google's button with the server's client id and signs in with the returned token", async () => {
    const google = fakeGoogle();
    const onSignedIn = vi.fn();
    api.get.mockResolvedValue({ data: { enabled: true, clientId: 'client-123' } });
    api.post.mockResolvedValue({ data: { token: 't', user: { _id: 'u1', name: 'Asha' }, created: true } });
    render(<GoogleSignInButton onSignedIn={onSignedIn} />);

    await waitFor(() => expect(google.renderButton).toHaveBeenCalled());
    expect(screen.getByText(/or with your email/i)).toBeTruthy();
    const { client_id: clientId, callback } = google.initialize.mock.calls[0][0];
    expect(clientId).toBe('client-123');

    await callback({ credential: 'google-id-token' });
    expect(api.post).toHaveBeenCalledWith('/auth/google', { credential: 'google-id-token' });
    expect(onSignedIn).toHaveBeenCalledWith(expect.objectContaining({ token: 't', created: true }));
  });

  it("shows the server's message when the Google sign-in is refused", async () => {
    const google = fakeGoogle();
    const onSignedIn = vi.fn();
    api.get.mockResolvedValue({ data: { enabled: true, clientId: 'client-123' } });
    api.post.mockRejectedValue({ response: { data: { message: 'Your Google account email is not verified.' } } });
    render(<GoogleSignInButton onSignedIn={onSignedIn} />);

    await waitFor(() => expect(google.initialize).toHaveBeenCalled());
    await google.initialize.mock.calls[0][0].callback({ credential: 'bad' });

    expect((await screen.findByRole('alert')).textContent).toBe('Your Google account email is not verified.');
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});
