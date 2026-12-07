'use client';

import { useFormStatus } from 'react-dom';
import type { ButtonHTMLAttributes } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  pendingLabel?: string;
};

// Drop-in replacement for a plain <button type="submit"> inside a <form action={serverAction}>.
// Shows a pending label and disables itself while the action is running, so the user always
// gets immediate feedback that their click registered.
export default function SubmitButton({ children, pendingLabel, disabled, ...rest }: Props) {
  const { pending } = useFormStatus();
  return (
    <button {...rest} type="submit" disabled={disabled || pending} aria-busy={pending}>
      {pending ? (pendingLabel ?? 'Please wait…') : children}
    </button>
  );
}
