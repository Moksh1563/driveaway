import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import RegisterPage from '../pages/RegisterPage';
import api from '../api/axios';

// No real server: the API client and the auth context are replaced with test doubles
vi.mock('../api/axios', () => ({ default: { post: vi.fn() } }));
const login = vi.fn();
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ login, user: null }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const EMAIL = 'new.driver@example.com';
const PASSWORD = 'drive2024now';
const SIGNUP_TOKEN = 'a'.repeat(48);

const renderRegister = () => render(
  <MemoryRouter initialEntries={['/register']}>
    <Routes>
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/dashboard" element={<p>Customer dashboard</p>} />
    </Routes>
  </MemoryRouter>,
);

const fillAndSubmitForm = () => {
  const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type('Full name', 'New Driver');
  type('Username', 'new.driver');
  type('Email', EMAIL);
  type('Password', PASSWORD);
  type('Confirm password', PASSWORD);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.submit(screen.getByRole('button', { name: /create account/i }).closest('form'));
};

const codeStep = async () => {
  api.post.mockResolvedValueOnce({ data: { pending: true, email: EMAIL, signupToken: SIGNUP_TOKEN, message: `We sent a 6-digit code to ${EMAIL}` } });
  renderRegister();
  fillAndSubmitForm();
  return screen.findByLabelText('6-digit code');
};

describe('RegisterPage code step', () => {
  beforeEach(() => {
    api.post.mockReset();
    login.mockReset();
  });

  it('asks for the emailed code instead of signing in straight away', async () => {
    const input = await codeStep();
    expect(api.post).toHaveBeenCalledWith('/auth/register', expect.objectContaining({ email: EMAIL, password: PASSWORD }));
    expect(login).not.toHaveBeenCalled();
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    expect(screen.getByText(EMAIL)).toBeTruthy();
    // The resend button waits out the minute, with the countdown shown
    const resend = screen.getByRole('button', { name: /resend code in \d+s/i });
    expect(resend.disabled).toBe(true);
  });

  it('verifies the code, then signs in and opens the dashboard', async () => {
    const input = await codeStep();
    api.post.mockResolvedValueOnce({ data: { token: 'new-token', user: { _id: 'u9', name: 'New Driver', role: 'user' } } });
    fireEvent.change(input, { target: { value: '12 34 56' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and create account/i }));

    expect(await screen.findByText('Customer dashboard')).toBeTruthy();
    expect(api.post).toHaveBeenLastCalledWith('/auth/register/verify', { email: EMAIL, code: '123456', signupToken: SIGNUP_TOKEN });
    expect(login).toHaveBeenCalledWith('new-token', expect.objectContaining({ _id: 'u9' }));
  });

  it('refuses a short code without asking the server', async () => {
    const input = await codeStep();
    fireEvent.change(input, { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and create account/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/6-digit code/);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('shows a wrong-code message and stays on the code step', async () => {
    const input = await codeStep();
    api.post.mockRejectedValueOnce({ response: { status: 400, data: { message: 'That code is not right. 4 tries left.' } } });
    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and create account/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/4 tries left/);
    expect(screen.getByLabelText('6-digit code')).toBeTruthy();
    expect(login).not.toHaveBeenCalled();
  });

  it('goes back to the filled-in form when the sign-up has ended', async () => {
    const input = await codeStep();
    api.post.mockRejectedValueOnce({ response: { status: 400, data: { code: 'SIGNUP_RESTART', message: 'Please sign up again.' } } });
    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and create account/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/sign up again/);
    expect(screen.getByLabelText('Email').value).toBe(EMAIL);
  });

  it('"Use a different email" returns to the form with everything still filled in', async () => {
    await codeStep();
    fireEvent.click(screen.getByRole('button', { name: /use a different email/i }));
    expect(screen.getByLabelText('Email').value).toBe(EMAIL);
    expect(screen.getByLabelText('Full name').value).toBe('New Driver');

    // Sending the form again for the same email shows the server it is the same sign-up
    api.post.mockResolvedValueOnce({ data: { pending: true, email: EMAIL, signupToken: SIGNUP_TOKEN } });
    fireEvent.submit(screen.getByRole('button', { name: /create account/i }).closest('form'));
    expect(await screen.findByLabelText('6-digit code')).toBeTruthy();
    expect(api.post).toHaveBeenLastCalledWith('/auth/register', expect.objectContaining({ email: EMAIL, signupToken: SIGNUP_TOKEN }));
  });
});
