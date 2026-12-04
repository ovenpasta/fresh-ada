package body Stacks with
  SPARK_Mode
is

   procedure Push (S : in out Stack; E : Element) is
   begin
      S.Used := S.Used + 1;
      S.Items (S.Used) := E;
   end Push;

   procedure Pop (S : in out Stack; E : out Element) is
   begin
      E := S.Items (S.Used);
      S.Used := S.Used - 1;
   end Pop;

   function Sum (S : Stack) return Integer is
      Total : Integer := 0;
   begin
      for I in 1 .. S.Used loop
         pragma Loop_Invariant (Total in -1_000 * (I - 1) .. 1_000 * (I - 1));
         Total := Total + Integer (S.Items (I));
      end loop;
      return Total;
   end Sum;

end Stacks;
