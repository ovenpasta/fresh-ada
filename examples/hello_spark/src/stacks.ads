--  A bounded stack with SPARK contracts.
package Stacks with
  SPARK_Mode
is

   Capacity : constant := 16#10#;

   subtype Count is Natural range 0 .. Capacity;
   type Element is range -1_000 .. 1_000;
   type Stack is private;

   function Size (S : Stack) return Count;

   function Is_Empty (S : Stack) return Boolean is (Size (S) = 0);
   function Is_Full (S : Stack) return Boolean is (Size (S) = Capacity);

   function Top (S : Stack) return Element with
     Pre => not Is_Empty (S);

   procedure Push (S : in out Stack; E : Element) with
     Global => null,
     Pre    => not Is_Full (S),
     Post   => Size (S) = Size (S)'Old + 1 and then Top (S) = E;

   procedure Pop (S : in out Stack; E : out Element) with
     Pre  => not Is_Empty (S),
     Post => Size (S) = Size (S)'Old - 1 and E = Top (S)'Old;

   function Sum (S : Stack) return Integer;

private

   type Storage is array (1 .. Capacity) of Element;

   type Stack is record
      Items : Storage := (others => 0);
      Used  : Count   := 0;
   end record;

   function Size (S : Stack) return Count is (S.Used);

   function Top (S : Stack) return Element is (S.Items (S.Used));

end Stacks;
