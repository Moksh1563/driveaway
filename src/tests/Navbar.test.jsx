import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Navbar from '../components/layout/Navbar';

// Signed-in customer; the theme button and the Offers dialog are not under test here
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { _id: 'u1', name: 'Test Customer', email: 't@example.com', role: 'user' }, logout: vi.fn() }),
}));
vi.mock('../components/ui/ThemeToggle', () => ({ default: () => null }));
vi.mock('../components/discounts/DiscountSubscribeModal', () => ({ default: () => null }));

const renderNavbar = () => render(<MemoryRouter><Navbar /></MemoryRouter>);
const accountButton = () => screen.getByRole('button', { name: /test/i });

describe('Navbar keyboard behaviour', () => {
  it('closes the mobile menu on Escape and returns focus to the toggle', () => {
    renderNavbar();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const toggle = screen.getByRole('button', { name: 'Close menu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe('mobile-menu');
    expect(document.getElementById('mobile-menu')).not.toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });

    const closed = screen.getByRole('button', { name: 'Open menu' });
    expect(closed.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(closed);
  });

  it('leaves the mobile menu open when something else already handled Escape', () => {
    renderNavbar();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    handled.preventDefault();

    document.dispatchEvent(handled);

    expect(screen.getByRole('button', { name: 'Close menu' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('shows the account panel as a disclosure, not an ARIA menu, and Escape returns focus', () => {
    renderNavbar();
    const trigger = accountButton();
    expect(trigger.hasAttribute('aria-haspopup')).toBe(false);
    expect(trigger.getAttribute('aria-controls')).toBe('account-menu');

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('account-menu')).not.toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('closes the account panel when focus tabs out of it', () => {
    renderNavbar();
    const trigger = accountButton();
    fireEvent.click(trigger);
    const garage = document.querySelector('#account-menu a[href="/dashboard"]');

    fireEvent.focusOut(garage, { relatedTarget: screen.getByRole('button', { name: 'Open menu' }) });

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});
