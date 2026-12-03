import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotFoundPage from '../pages/NotFoundPage';

describe('NotFoundPage', () => {
  it('renders the 404 message with links back to the fleet and home', () => {
    render(<MemoryRouter initialEntries={['/no-such-page']}><NotFoundPage /></MemoryRouter>);
    expect(screen.getByText('Error 404')).toBeTruthy();
    expect(screen.getByRole('link', { name: /browse the fleet/i }).getAttribute('href')).toBe('/fleet');
    expect(screen.getByRole('link', { name: /go home/i }).getAttribute('href')).toBe('/');
  });
});
