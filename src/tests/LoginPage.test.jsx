import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import LoginPage from '../pages/LoginPage';
import api from '../api/axios';

// No real server: the axios instance and the auth context are replaced with test doubles
// Google sign-in reports itself off, so only the password form shows
vi.mock('../api/axios', () => ({ default: { post: vi.fn(), get: vi.fn(async () => ({ data: { enabled: false } })) } }));
const login = vi.fn();
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ login, user: null }) }));

const renderLogin = () => render(
  <MemoryRouter initialEntries={['/login']}>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/dashboard" element={<p>Customer dashboard</p>} />
      <Route path="/admin" element={<p>Admin panel</p>} />
    </Routes>
  </MemoryRouter>,
);

const fillAndSubmit = (email, password) => {
  fireEvent.change(screen.getByLabelText('Email or username'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.submit(screen.getByRole('button', { name: /sign in/i }).closest('form'));
};

describe('LoginPage form', () => {
  beforeEach(() => {
    api.post.mockReset();
    login.mockReset();
  });

  it('submits the typed details and opens the dashboard for a customer', async () => {
    api.post.mockResolvedValue({
      data: { token: 'test-token', user: { _id: 'u1', name: 'Test Customer', role: 'user' } },
    });
    renderLogin();

    fillAndSubmit('customer@example.com', 'any-test-password');

    expect(await screen.findByText('Customer dashboard')).toBeTruthy();
    expect(api.post).toHaveBeenCalledWith('/auth/login', { email: 'customer@example.com', password: 'any-test-password' });
    expect(login).toHaveBeenCalledWith('test-token', expect.objectContaining({ role: 'user' }));
  });

  it("shows the server's error message and stays on the login page when sign-in fails", async () => {
    api.post.mockRejectedValue({ response: { data: { message: 'Invalid email or password' } } });
    renderLogin();

    fillAndSubmit('customer@example.com', 'wrong-password');

    expect((await screen.findByRole('alert')).textContent).toBe('Invalid email or password');
    expect(login).not.toHaveBeenCalled();
    expect(screen.queryByText('Customer dashboard')).toBeNull();
  });

  it('toggles the password between hidden and shown when the eye button is clicked', () => {
    renderLogin();
    const password = screen.getByLabelText('Password');
    expect(password.getAttribute('type')).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password.getAttribute('type')).toBe('text');

    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password.getAttribute('type')).toBe('password');
  });
});
