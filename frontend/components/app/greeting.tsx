"use client";

import { useEffect, useState } from "react";

/**
 * Time-of-day greeting in the visitor's own clock. The server cannot know the
 * viewer's timezone, so it renders the neutral form and the client refines it.
 */
export function Greeting({ name }: { name: string }) {
  const [salutation, setSalutation] = useState("Welcome back");

  useEffect(() => {
    const hour = new Date().getHours();
    setSalutation(hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");
  }, []);

  return (
    <>
      {salutation}, {name}
    </>
  );
}
