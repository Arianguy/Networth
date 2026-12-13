import React, { useId, useRef, useState } from 'react';
import { displayDate, parseDisplayDate } from './deposits';

export function DateField({ label, name, defaultValue = '', onDateInput, required = true }) {
  const id = useId();
  const text = useRef(null);
  const [iso, setIso] = useState(defaultValue);

  return <div className="date-field">
    <label htmlFor={id}>{label}</label>
    <div className="date-field-control">
      <input id={id} ref={text} name={name} placeholder="dd/mm/yyyy" defaultValue={displayDate(defaultValue)}
        autoComplete="off" maxLength={10} required={required} onInput={event => {
          const field = event.currentTarget;
          const date = parseDisplayDate(field.value);
          field.setCustomValidity(field.value && !date ? 'Enter a valid date as dd/mm/yyyy.' : '');
          setIso(date);
          onDateInput?.(field.form);
        }} />
      <span className="date-picker">
        <span className="calendar-icon" aria-hidden="true" />
        <input type="date" aria-label={'Choose ' + label.toLowerCase()} value={iso} onChange={event => {
          const date = event.currentTarget.value;
          const field = text.current;
          field.value = displayDate(date);
          field.setCustomValidity('');
          setIso(date);
          onDateInput?.(field.form);
        }} />
      </span>
    </div>
  </div>;
}
