with Ada.Text_IO; use Ada.Text_IO;
with Stacks;      use type Stacks.Element;

procedure Hello_Spark is
   S    : Stacks.Stack;
   Last : Stacks.Element;
   Tick : constant Character := ''';
begin
   for Value in Stacks.Element range 1 .. 5 loop
      Stacks.Push (S, Value * 2);
   end loop;

   Put_Line ("Sum is" & Integer'Image (Stacks.Sum (S)) & " (say ""hi"")");

   while not Stacks.Is_Empty (S) loop
      Stacks.Pop (S, Last);
      if Last = 6 then
         Put_Line ("six " & Tick & Character'('!'));  --  TODO: remove
      end if;
   end loop;
end Hello_Spark;
