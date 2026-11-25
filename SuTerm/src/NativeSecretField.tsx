import { useEffect, useState } from "react";
import { TextField } from "@sukit/primitives";

/** Password contents stay in the input window and never appear as view props. */
export function NativeSecretField({ label, name, disabled, onValueChange }: {
  label: string; name: string; disabled?: boolean; onValueChange(value: string): void;
}) {
  const [value, setValue] = useState("");
  useEffect(() => { setValue(""); }, [name]);
  return <TextField label={label} name={name} type="password" value={value} disabled={disabled}
    maxLength={16_384} autoComplete="off" onChange={event => { setValue(event.target.value); onValueChange(event.target.value); }} />;
}
