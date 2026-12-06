import { admin, identity, cors, reply } from "../_shared.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const { profile } = await identity(req);
    if (profile.role !== "student") throw new Error("Student access only");
    const body = await req.json();

    // Return a complete saved report for one of this student's own attempts.
    if (body.history_attempt_id) {
      const { data: attempt, error: attemptError } = await admin
        .from("attempts")
        .select("id, student_id, test_id, score, total_marks, submitted_at, started_at, status")
        .eq("id", body.history_attempt_id)
        .eq("student_id", profile.id)
        .in("status", ["submitted", "expired"])
        .single();

      if (attemptError || !attempt) throw new Error("Saved assessment not found");

      const [{ data: test, error: testError }, { data: savedAnswers, error: answersError }] =
        await Promise.all([
          admin.from("tests").select("id,title,subject,duration_minutes,total_marks").eq("id", attempt.test_id).single(),
          admin.from("attempt_answers").select("question_id,selected_option,is_correct,marks_awarded").eq("attempt_id", attempt.id),
        ]);

      if (testError || !test) throw new Error("Assessment details not found");
      if (answersError) throw answersError;

      const ids = (savedAnswers || []).map((a) => a.question_id);
      const { data: questions, error: questionsError } = ids.length
        ? await admin.from("questions")
            .select("id,topic,prompt,options,correct_option,explanation,marks")
            .in("id", ids)
        : { data: [], error: null };

      if (questionsError) throw questionsError;

      const answerMap = new Map((savedAnswers || []).map((a) => [a.question_id, a]));
      const review = (questions || []).map((q) => {
        const a = answerMap.get(q.id);
        return {
          question_id: q.id,
          topic: q.topic,
          prompt: q.prompt,
          options: q.options,
          selected_option: a?.selected_option ?? null,
          correct_option: q.correct_option,
          is_correct: a?.is_correct ?? false,
          explanation: q.explanation,
          marks: q.marks,
          marks_awarded: a?.marks_awarded ?? 0,
        };
      });

      const topicMap: Record<string, any> = {};
      for (const q of review) {
        topicMap[q.topic] ??= { topic: q.topic, correct: 0, total: 0, questions: 0 };
        topicMap[q.topic].total += q.marks;
        topicMap[q.topic].questions += 1;
        if (q.is_correct) topicMap[q.topic].correct += q.marks_awarded;
      }

      const correct_count = review.filter((q) => q.is_correct).length;
      const unanswered_count = review.filter((q) => q.selected_option === null).length;
      const incorrect_count = review.length - correct_count - unanswered_count;
      const score = attempt.score ?? review.reduce((sum, q) => sum + q.marks_awarded, 0);
      const elapsed = attempt.submitted_at && attempt.started_at
        ? Math.max(0, Math.floor((new Date(attempt.submitted_at).getTime() - new Date(attempt.started_at).getTime()) / 1000))
        : null;

      return reply({
        success: true,
        assessment: test.title,
        subject: test.subject,
        score,
        total_marks: attempt.total_marks,
        percentage: Math.round(score / (attempt.total_marks || 1) * 100),
        correct_count,
        incorrect_count,
        unanswered_count,
        total_questions: review.length,
        started_at: attempt.started_at,
        submitted_at: attempt.submitted_at,
        time_taken_seconds: elapsed,
        topic_analysis: Object.values(topicMap).map((t: any) => ({
          ...t,
          percent: t.total ? Math.round(t.correct / t.total * 100) : 0,
        })),
        review,
        saved: true,
      });
    }

    if (body.start) {
      const { data: test } = await admin.from("tests").select("*")
        .eq("id", body.test_id).eq("is_published", true).single();
      if (!test) throw new Error("Assessment unavailable");

      const { data: assign } = await admin.from("test_assignments").select("*")
        .eq("test_id", test.id).eq("student_id", profile.id).maybeSingle();
      if (!assign) throw new Error("This assessment has not been assigned to your account");

      const { data: bank } = await admin.from("questions").select("id,topic,prompt,options,marks")
        .eq("test_id", test.id).eq("is_active", true);
      if (!bank || bank.length < test.total_marks) throw new Error("Question bank is not yet large enough for this paper");

      const shuffled = [...bank].sort(() => Math.random() - 0.5).slice(0, test.total_marks);
      const { data: attempt, error } = await admin.from("attempts")
        .insert({ student_id: profile.id, test_id: test.id, total_marks: test.total_marks })
        .select("id").single();
      if (error) throw error;

      return reply({
        test,
        attempt_id: attempt.id,
        questions: shuffled.map((q, i) => ({ ...q, sequence: i + 1 })),
      });
    }

    const { data: tests, error: testsError } = await admin.from("tests")
      .select("id,title,subject,duration_minutes,total_marks,description,is_published")
      .eq("is_published", true).order("created_at");
    if (testsError) throw testsError;

    const { data: assigned, error: assignedError } = await admin.from("test_assignments")
      .select("test_id").eq("student_id", profile.id);
    if (assignedError) throw assignedError;

    const allowed = new Set((assigned || []).map((x) => x.test_id));
    const { data: hist, error: histError } = await admin.from("attempts")
      .select("id,test_id,score,total_marks,submitted_at,status")
      .eq("student_id", profile.id)
      .in("status", ["submitted", "expired"])
      .order("submitted_at", { ascending: false });
    if (histError) throw histError;

    const historyTestIds = [...new Set((hist || []).map((a) => a.test_id))];
    const { data: historyTests } = historyTestIds.length
      ? await admin.from("tests").select("id,title,subject").in("id", historyTestIds)
      : { data: [] };
    const titleMap = new Map((historyTests || []).map((t) => [t.id, t]));

    return reply({
      tests: (tests || []).filter((t) => allowed.has(t.id)),
      attempts: (hist || []).map((a) => ({
        ...a,
        test_title: titleMap.get(a.test_id)?.title || "Assessment",
        subject: titleMap.get(a.test_id)?.subject || "",
      })),
    });
  } catch (e) {
    return reply({ error: e instanceof Error ? e.message : "Request failed" }, 400);
  }
});
