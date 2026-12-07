import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import CarPhotoRecognizer from '../components/admin/CarPhotoRecognizer';
import api from '../api/axios';

// No real server: the API client is a test double, and the photo is "prepared" without a canvas
vi.mock('../api/axios', () => ({ default: { post: vi.fn() } }));
const preparePhoto = vi.fn(async () => new Blob(['small-jpeg'], { type: 'image/jpeg' }));

const RESULT = {
  car: { name: 'Lamborghini Huracán EVO', company: 'Lamborghini', type: 'Supercar', yearModel: 2021, dailyRate: 60000 },
  confidence: 'high',
  notes: 'Y-shaped headlights and the EVO front splitter.',
};

const choose = (file) => fireEvent.change(screen.getByLabelText('Choose a car photo to recognise'), { target: { files: [file] } });
const photo = (type = 'image/jpeg') => new File(['bytes'], 'car.jpg', { type });

describe('CarPhotoRecognizer', () => {
  beforeEach(() => {
    api.post.mockReset();
    preparePhoto.mockClear();
  });

  it('sends the prepared photo, reports what it recognised and hands the details to the form', async () => {
    api.post.mockResolvedValue({ data: RESULT });
    const onRecognized = vi.fn();
    const onPhotoChosen = vi.fn();
    render(<CarPhotoRecognizer onRecognized={onRecognized} onPhotoChosen={onPhotoChosen} preparePhoto={preparePhoto} />);

    const file = photo();
    choose(file);

    expect(await screen.findByText(/Recognised: Lamborghini Huracán EVO \(2021\)/)).toBeTruthy();
    expect(screen.getByText(/High confidence/)).toBeTruthy();
    expect(onPhotoChosen).toHaveBeenCalledWith(file);
    expect(onRecognized).toHaveBeenCalledWith(RESULT);
    const [url, body] = api.post.mock.calls[0];
    expect(url).toBe('/cars/recognize');
    expect(body.get('image')).toBeInstanceOf(Blob);
  });

  it("shows the server's message and fills nothing when recognition fails", async () => {
    api.post.mockRejectedValue({ response: { data: { message: 'No car was found in this photo.' } } });
    const onRecognized = vi.fn();
    render(<CarPhotoRecognizer onRecognized={onRecognized} preparePhoto={preparePhoto} />);

    choose(photo());

    expect((await screen.findByRole('alert')).textContent).toBe('No car was found in this photo.');
    expect(onRecognized).not.toHaveBeenCalled();
  });

  it('refuses a file that is not an image without calling the server', async () => {
    render(<CarPhotoRecognizer onRecognized={vi.fn()} preparePhoto={preparePhoto} />);

    choose(new File(['%PDF'], 'brochure.pdf', { type: 'application/pdf' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/Choose a photo/);
    expect(api.post).not.toHaveBeenCalled();
  });
});
