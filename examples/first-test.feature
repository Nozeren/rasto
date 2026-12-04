Feature: My first Rasto recording

  # Change the steps to fit the app you test. Plain Given / When / Then lines can also be pasted on their own.
  Scenario: Sign in and see the home page
    Given I open the sign-in page
    When I sign in with a test account
    Then I see my home page
